from __future__ import annotations

import csv
import datetime
import json
import os
import re
import threading
import zipfile
import zlib
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from pathlib import Path, PureWindowsPath
from typing import Any

from pydantic import BaseModel

from core.errors import describe_row
from core.models import (
    AttemptRecord,
    ExportManifest,
    MistakeRecord,
    PaperRecord,
    Sitting,
)
from core.settings import app_settings

#: The columns 2.x has, so that it can still open the file. ``PaperRecord`` is
#: the four about files; ``_copy_scores`` fills in the other five.
_COLUMNS: list[str] = [
    "paper_id",
    "status",
    "qp_path",
    "ms_path",
    "score_raw",
    "score_total",
    "percentage",
    "sent_to_gn",
    "timestamp",
]


# ---------------------------------------------------------------------------
# CSV helpers
# ---------------------------------------------------------------------------
#
# ``newline=""`` on both sides is load-bearing on Windows, not decoration: the
# csv module writes its own ``\r\n``, so letting text mode translate as well
# produces ``\r\r\n`` and a blank line between every row.


#: Held while a table is open. Windows will not replace a file another thread
#: has open for reading.
_file_lock = threading.Lock()

#: Held from reading ``data.csv`` to writing it back: papers are added on the
#: download's thread while a score is recorded on another.
_library_lock = threading.RLock()


def _read_rows(path: Path) -> list[dict[str, str | None]]:
    """Every row of *path*, or a ``ValueError`` naming a file that is no table."""
    try:
        with _file_lock, path.open("r", encoding="utf-8", newline="") as fh:
            return list(csv.DictReader(fh))
    except UnicodeDecodeError as exc:
        raise ValueError(f"{path.name} 不是 UTF-8 编码") from exc
    except csv.Error as exc:
        raise ValueError(f"{path.name} 不是 CSV 表格：{exc}") from exc


def _write_rows(
    path: Path, columns: list[str], rows: Sequence[Mapping[str, object]]
) -> None:
    """Replace *path* with *rows*, whole or not at all: these tables are the
    only copy of the scores, and a write can be cut short anywhere."""
    staged = path.with_name(f"{path.name}.tmp")
    with _file_lock:
        try:
            with staged.open("w", encoding="utf-8", newline="") as fh:
                writer = csv.DictWriter(fh, fieldnames=columns)
                writer.writeheader()
                writer.writerows(rows)
            _flush(staged)
            os.replace(staged, path)
        except BaseException:
            with suppress(OSError):
                staged.unlink(missing_ok=True)
            raise


def _flush(path: Path) -> None:
    """Force *path* to the disk. A rename can outlive a power cut that its
    file's contents did not, which would leave an empty table in place."""
    with path.open("r+b") as fh:
        os.fsync(fh.fileno())


def _cell(row: Mapping[str, str | None], key: str) -> str:
    """One cell as a stripped string — blank for a missing or empty column."""
    return (row.get(key) or "").strip()


def _number(row: Mapping[str, str | None], key: str) -> float | None:
    """Blank → None, leaving the field's own validator to judge the blank.

    Never NaN: a blank cell parsed as NaN passes both the non-negative and the
    ``score <= max_score`` checks, since ``nan < 0`` and ``nan > max`` are both
    False — a mark that is silently neither too low nor too high. None cannot
    pass any of them.
    """
    value = _cell(row, key)
    try:
        return float(value) if value else None
    except ValueError as exc:
        raise ValueError(f"{key} 不是数字: {value!r}") from exc


def _when(row: Mapping[str, str | None], key: str) -> datetime.datetime:
    value = _cell(row, key)
    if not value:
        raise ValueError(f"{key} 不是日期")
    try:
        return datetime.datetime.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{key} 不是日期: {value!r}") from exc


def _json_list(row: Mapping[str, str | None], key: str) -> object:
    """A list cell; blank is the empty list. The model checks that it is one."""
    value = _cell(row, key)
    try:
        return json.loads(value) if value else []
    except ValueError as exc:
        raise ValueError(f"{key} 格式不对") from exc


def _list_cell(items: Sequence[object]) -> str:
    return json.dumps(items, ensure_ascii=False) if items else ""


def _local_pdf(path: str) -> str:
    """*path*, or this machine's copy of it when *path* does not exist here.

    A data.csv synced from Windows holds ``C:\\…\\pdfs\\<id>.pdf``; on a Mac
    the same file sits in this machine's ``pdfs/``. ``PureWindowsPath`` reads
    the name off either separator.
    """
    if not path or Path(path).is_file():
        return path
    local = app_settings.pdfs_dir / PureWindowsPath(path).name
    return str(local) if local.is_file() else path


def _load_validated[T: BaseModel](
    path: Path,
    model: type[T],
    to_dict: Callable[[Mapping[str, str | None]], dict[str, object]],
) -> list[T]:
    """Read every row of *path* into *model*, or raise a ``ValueError`` naming
    the file and every bad row — all at once rather than silently dropping
    any. The message reaches the page when a score cannot be saved.
    """
    records: list[T] = []
    errors: list[str] = []
    for n, row in enumerate(_read_rows(path), 1):
        try:
            records.append(model.model_validate(to_dict(row), strict=False))
        # ValidationError, or a date, number or JSON cell that would not parse.
        except ValueError as exc:
            errors.append(f"第 {n} 条：{describe_row(exc)}")
    if errors:
        raise ValueError(
            f"{path.name} 有 {len(errors)} 条读不出来：\n" + "\n".join(errors)
        )
    return records


def _library_row(row: Mapping[str, str | None]) -> dict[str, str]:
    cells = {column: _cell(row, column) for column in _COLUMNS}
    # 2.x refuses a file with a blank status.
    return {**cells, "status": cells["status"] or "Pending"}


def _score_cells(sittings: Sequence[Sitting], paper_id: str) -> dict[str, str]:
    """A paper's score as 2.x keeps it: its latest complete whole sitting."""
    own = sorted(
        (
            s for s in sittings
            if s.kind == "paper" and not s.partial
            and s.source.lower() == paper_id.lower()
        ),
        key=lambda s: s.done_at,
    )
    if not own:
        return {
            "status": "Pending", "score_raw": "", "score_total": "",
            "percentage": "", "timestamp": "",
        }
    last = own[-1]
    return {
        "status": "Completed",
        "score_raw": str(last.score_raw),
        "score_total": str(last.score_total),
        "percentage": str(last.percentage),
        "timestamp": last.done_at.isoformat(),
    }


def _copy_scores(
    library: Path, sittings: Sequence[Sitting], sources: set[str]
) -> None:
    """Copy the scores of the papers in *sources* onto their ``data.csv`` rows.

    For 2.x only: nothing here reads them back. So a library that cannot be
    written, open in Excel say, does not fail the score just recorded; its row
    is behind until that paper's next score.
    """
    wanted = {s.lower() for s in sources}
    with suppress(OSError, ValueError), _library_lock:
        rows = [_library_row(r) for r in _read_rows(library)]
        scored = [
            {**r, **_score_cells(sittings, r["paper_id"])}
            if r["paper_id"].lower() in wanted else r
            for r in rows
        ]
        if scored != rows:
            _write_rows(library, _COLUMNS, scored)


class CSVStore:
    """Handles all persistence for PaperRecord objects via a flat CSV file."""

    def __init__(self, csv_path: Path = app_settings.data_csv) -> None:
        self._path = csv_path
        self._ensure_file()

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def load_all(self) -> list[PaperRecord]:
        """Read CSV → validate every row → return list of PaperRecords."""
        return _load_validated(self._path, PaperRecord, self._row_to_dict)

    def save_all(self, records: Sequence[PaperRecord]) -> None:
        """Validate and overwrite the entire CSV with the given records. A
        paper already in it keeps its score cells."""
        with _library_lock:
            old = {_cell(r, "paper_id"): r for r in _read_rows(self._path)}
            _write_rows(self._path, _COLUMNS, [
                _library_row({**old.get(r.paper_id, {}), **self._record_to_row(r)})
                for r in records
            ])

    def append(self, record: PaperRecord) -> None:
        """Append a single validated record to the CSV."""
        with _library_lock:
            existing = self.load_all()
            if any(r.paper_id == record.paper_id for r in existing):
                raise ValueError(f"{record.paper_id} 已经在库里了")
            self.save_all([*existing, record])
            # A paper deleted from the library keeps its sittings.
            sittings = self._path.with_name("sittings.csv")
            if sittings.exists():
                with suppress(OSError, ValueError):
                    scores = SittingStore(sittings).load_all()
                    _copy_scores(self._path, scores, {record.paper_id})

    def update(self, updated: PaperRecord) -> None:
        """Replace the row matching updated.paper_id."""
        with _library_lock:
            records = self.load_all()
            for i, r in enumerate(records):
                if r.paper_id == updated.paper_id:
                    records[i] = updated
                    self.save_all(records)
                    return
        raise KeyError(f"paper_id '{updated.paper_id}' not found in store")

    def delete(self, paper_id: str) -> None:
        """Remove the row with the given paper_id."""
        with _library_lock:
            records = self.load_all()
            filtered = [r for r in records if r.paper_id != paper_id]
            if len(filtered) == len(records):
                raise KeyError(f"paper_id '{paper_id}' not found in store")
            self.save_all(filtered)

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    def _ensure_file(self) -> None:
        """Create an empty CSV with headers if it doesn't exist yet."""
        if not self._path.exists():
            _write_rows(self._path, _COLUMNS, [])

    @staticmethod
    def _row_to_dict(row: Mapping[str, str | None]) -> dict[str, object]:
        """Convert a raw CSV row (all strings) into types Pydantic can coerce."""
        return {
            "paper_id": _cell(row, "paper_id"),
            "qp_path": _local_pdf(_cell(row, "qp_path")),
            "ms_path": _local_pdf(_cell(row, "ms_path")),
            "sent_to_gn": _cell(row, "sent_to_gn").lower() in {"true", "1", "yes"},
        }

    @staticmethod
    def _record_to_row(record: PaperRecord) -> dict[str, str]:
        """Serialize a PaperRecord to a flat dict of CSV cells."""
        return {
            "paper_id": record.paper_id,
            "qp_path": record.qp_path,
            "ms_path": record.ms_path,
            "sent_to_gn": str(record.sent_to_gn),
        }


# Canonical column order that matches MistakeRecord's fields
_MISTAKE_COLUMNS: list[str] = [
    "paper_id",
    "question_id",
    "topic_id",
    "topic_name",
    "score",
    "max_score",
    "comment",
    "timestamp",
    "sitting_id",
]


class MistakeStore:
    """Persistence for MistakeRecord objects — the mistake notebook's store.

    A separate class rather than a generic rewrite of ``CSVStore``, whose
    methods are typed to ``PaperRecord``. A row belongs to the sitting that
    lost the mark: saving a sitting again replaces its own rows, and other
    sittings of the same paper keep theirs.
    """

    def __init__(self, csv_path: Path = app_settings.mistakes_csv) -> None:
        self._path = csv_path
        self._ensure_file()

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def load_all(self) -> list[MistakeRecord]:
        """Read CSV → validate every row → return list of MistakeRecords."""
        return _load_validated(self._path, MistakeRecord, self._row_to_dict)

    def save_all(self, records: Sequence[MistakeRecord]) -> None:
        """Validate and overwrite the entire CSV with the given records."""
        _write_rows(
            self._path, _MISTAKE_COLUMNS, [self._record_to_row(r) for r in records]
        )

    def append_many(self, records: Sequence[MistakeRecord]) -> None:
        """Append a whole grading run's mistakes in one rewrite.

        Nothing is replaced, whichever sitting the rows name. One paper yields
        a dozen or so rows at once; appending them one at a time would reload
        and rewrite the file once per row.
        """
        if not records:
            return
        self.save_all([*self.load_all(), *records])

    def update_at(self, index: int, record: MistakeRecord) -> None:
        """Replace the row at *index* (its position in ``load_all``).

        By position rather than by key: two sittings of one paper repeat the
        same (paper_id, question_id) pair. The caller reads with ``load_all``
        and writes back the index it got.
        """
        records = self.load_all()
        if not 0 <= index < len(records):
            raise IndexError(
                f"no mistake row at index {index} (store holds {len(records)})"
            )
        records[index] = record
        self.save_all(records)

    def delete(self, paper_id: str, question_id: str | None = None) -> None:
        """Remove one paper's rows, or just one question's within it.

        A (paper_id, question_id) pair can match a row from each sitting of
        the paper; every match goes.
        """
        records = self.load_all()
        kept = [
            r
            for r in records
            if not (
                r.paper_id == paper_id
                and (question_id is None or r.question_id == question_id)
            )
        ]
        if len(kept) == len(records):
            target = (
                paper_id if question_id is None else f"{paper_id}/{question_id}"
            )
            raise KeyError(f"no mistake rows for '{target}'")
        self.save_all(kept)

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    def _ensure_file(self) -> None:
        """Create an empty CSV with headers if it doesn't exist yet."""
        if not self._path.exists():
            self._path.parent.mkdir(parents=True, exist_ok=True)
            _write_rows(self._path, _MISTAKE_COLUMNS, [])

    @staticmethod
    def _row_to_dict(row: Mapping[str, str | None]) -> dict[str, object]:
        """Convert a raw CSV row (all strings) into types Pydantic can coerce."""
        return {
            "paper_id": _cell(row, "paper_id"),
            "question_id": _cell(row, "question_id"),
            "topic_id": _cell(row, "topic_id") or None,
            "topic_name": _cell(row, "topic_name") or None,
            "score": _number(row, "score"),
            "max_score": _number(row, "max_score"),
            "comment": _cell(row, "comment"),
            "timestamp": _when(row, "timestamp"),
            "sitting_id": _cell(row, "sitting_id"),
        }

    @staticmethod
    def _record_to_row(record: MistakeRecord) -> dict[str, Any]:
        """Serialize a MistakeRecord to a flat dict of CSV cells."""
        return {
            "paper_id": record.paper_id,
            "question_id": record.question_id,
            "topic_id": record.topic_id,
            "topic_name": record.topic_name,
            "score": record.score,
            "max_score": record.max_score,
            "comment": record.comment,
            "timestamp": record.timestamp.isoformat(),
            "sitting_id": record.sitting_id,
        }


_ATTEMPT_COLUMNS: list[str] = [
    "paper_id",
    "question_id",
    "topic_id",
    "topic_name",
    "error_type",
    "model_topic_id",
    "model_error_type",
    "score",
    "max_score",
    "timestamp",
    "sitting_id",
    "comment",
    "marks",
]


class AttemptStore:
    """Every graded question, full marks included — ``attempts.csv``.

    Kept apart from ``MistakeStore`` rather than widening it: the 错题本 reads
    its file as "the questions I got wrong", and a full-mark row there would
    be one it has to filter out everywhere. Rows belong to sittings as its do.
    """

    def __init__(self, csv_path: Path = app_settings.attempts_csv) -> None:
        self._path = csv_path
        if not self._path.exists():
            self._path.parent.mkdir(parents=True, exist_ok=True)
            _write_rows(self._path, _ATTEMPT_COLUMNS, [])

    def load_all(self) -> list[AttemptRecord]:
        return _load_validated(self._path, AttemptRecord, self._row_to_dict)

    def save_all(self, records: Sequence[AttemptRecord]) -> None:
        _write_rows(
            self._path, _ATTEMPT_COLUMNS, [self._record_to_row(r) for r in records]
        )

    def append_many(self, records: Sequence[AttemptRecord]) -> None:
        """Append a whole grading run in one rewrite."""
        if records:
            self.save_all([*self.load_all(), *records])

    @staticmethod
    def _row_to_dict(row: Mapping[str, str | None]) -> dict[str, object]:
        return {
            "paper_id": _cell(row, "paper_id"),
            "question_id": _cell(row, "question_id"),
            "topic_id": _cell(row, "topic_id") or None,
            "topic_name": _cell(row, "topic_name") or None,
            "error_type": _cell(row, "error_type") or None,
            "model_topic_id": _cell(row, "model_topic_id") or None,
            "model_error_type": _cell(row, "model_error_type") or None,
            "score": _number(row, "score"),
            "max_score": _number(row, "max_score"),
            "timestamp": _when(row, "timestamp"),
            "sitting_id": _cell(row, "sitting_id"),
            "comment": _cell(row, "comment"),
            "marks": _json_list(row, "marks"),
        }

    @staticmethod
    def _record_to_row(record: AttemptRecord) -> dict[str, Any]:
        return {
            "paper_id": record.paper_id,
            "question_id": record.question_id,
            "topic_id": record.topic_id,
            "topic_name": record.topic_name,
            "error_type": record.error_type,
            "model_topic_id": record.model_topic_id,
            "model_error_type": record.model_error_type,
            "score": record.score,
            "max_score": record.max_score,
            "timestamp": record.timestamp.isoformat(),
            "sitting_id": record.sitting_id,
            "comment": record.comment,
            "marks": _list_cell([m.model_dump() for m in record.marks]),
        }


_SITTING_COLUMNS: list[str] = [
    "sitting_id",
    "kind",
    "source",
    "title",
    "done_at",
    "score_raw",
    "score_total",
    "missing",
    "answer_path",
]


class SittingStore:
    """Every scored sitting — ``sittings.csv``, one row per ``sitting_id``.

    ``put`` and ``delete`` also bring the score cells of the ``data.csv`` beside
    it up to date.
    """

    def __init__(self, csv_path: Path = app_settings.sittings_csv) -> None:
        self._path = csv_path
        if not self._path.exists():
            self._path.parent.mkdir(parents=True, exist_ok=True)
            _write_rows(self._path, _SITTING_COLUMNS, [])

    def load_all(self) -> list[Sitting]:
        return _load_validated(self._path, Sitting, self._row_to_dict)

    def save_all(self, records: Sequence[Sitting]) -> None:
        _write_rows(
            self._path, _SITTING_COLUMNS, [self._record_to_row(r) for r in records]
        )

    def get(self, sitting_id: str) -> Sitting | None:
        return next((s for s in self.load_all() if s.sitting_id == sitting_id), None)

    def put(self, sitting: Sitting) -> None:
        """Replace the sitting with the same id, or append it."""
        records = self.load_all()
        sources = {sitting.source}
        for i, r in enumerate(records):
            if r.sitting_id == sitting.sitting_id:
                sources.add(r.source)
                records[i] = sitting
                break
        else:
            records.append(sitting)
        self.save_all(records)
        _copy_scores(self._path.with_name("data.csv"), records, sources)

    def delete(self, sitting_id: str) -> None:
        records = self.load_all()
        kept = [r for r in records if r.sitting_id != sitting_id]
        if len(kept) == len(records):
            raise KeyError(f"sitting_id '{sitting_id}' not found in store")
        self.save_all(kept)
        gone = {r.source for r in records if r.sitting_id == sitting_id}
        _copy_scores(self._path.with_name("data.csv"), kept, gone)

    @staticmethod
    def _row_to_dict(row: Mapping[str, str | None]) -> dict[str, object]:
        return {
            "sitting_id": _cell(row, "sitting_id"),
            "kind": _cell(row, "kind"),
            "source": _cell(row, "source"),
            "title": _cell(row, "title"),
            "done_at": _when(row, "done_at"),
            "score_raw": _number(row, "score_raw"),
            "score_total": _number(row, "score_total"),
            "missing": _json_list(row, "missing"),
            "answer_path": _cell(row, "answer_path"),
        }

    @staticmethod
    def _record_to_row(record: Sitting) -> dict[str, Any]:
        return {
            "sitting_id": record.sitting_id,
            "kind": record.kind,
            "source": record.source,
            "title": record.title,
            "done_at": record.done_at.isoformat(),
            "score_raw": record.score_raw,
            "score_total": record.score_total,
            "missing": _list_cell(record.missing),
            "answer_path": record.answer_path,
        }


#: ``YYYYMMDD-HHMMSS-<kind>``: what names a ``.cpd``, and all it may be — the
#: id arrives from the page, and must not reach outside ``exports/``.
_EXPORT_ID_RE = re.compile(r"\d{8}-\d{6}-(practice|mistakes)")

#: What reading a ``.cpd`` that is damaged, or is not one, raises. Retrying
#: cannot help; ``zipfile`` and ``zlib`` errors are not ``ValueError``s.
DAMAGED_EXPORT = (ValueError, KeyError, zipfile.BadZipFile, zlib.error, EOFError)
#: Every way an export record cannot be read just now.
UNREADABLE_EXPORT = (OSError, *DAMAGED_EXPORT)


class ExportStore:
    """Export records: one ``.cpd`` per exported practice set or batch of
    mistakes — a zip of ``manifest.json`` and ``blank.pdf``.

    One file per export rather than a folder of them, so ``exports/`` holds
    exports and nothing else. A zip cannot be edited in place: every write
    builds a new one beside it and swaps it in, so a crash mid-write leaves
    the old record whole.
    """

    def __init__(self, directory: Path | None = None) -> None:
        self._dir = directory or app_settings.exports_dir

    def _path(self, export_id: str) -> Path:
        if not _EXPORT_ID_RE.fullmatch(export_id):
            raise ValueError(f"不是导出记录的编号: {export_id!r}")
        return self._dir / f"{export_id}.cpd"

    def load_all(self) -> list[ExportManifest]:
        """Every readable record, newest first. A file that is not one is
        skipped rather than failing the list."""
        out: list[ExportManifest] = []
        for path in self._dir.glob("*.cpd"):
            try:
                out.append(self.read(path.stem))
            except UNREADABLE_EXPORT:
                continue
        return sorted(out, key=lambda m: m.created_at, reverse=True)

    def read(self, export_id: str) -> ExportManifest:
        with zipfile.ZipFile(self._path(export_id)) as archive:
            return ExportManifest.model_validate_json(archive.read("manifest.json"))

    def blank_pdf(self, export_id: str) -> bytes:
        with zipfile.ZipFile(self._path(export_id)) as archive:
            return archive.read("blank.pdf")

    def write(self, manifest: ExportManifest, blank_pdf: bytes) -> Path:
        path = self._path(manifest.export_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        staged = path.with_suffix(".tmp")
        with zipfile.ZipFile(staged, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", manifest.model_dump_json(indent=2))
            archive.writestr("blank.pdf", blank_pdf)
        os.replace(staged, path)
        return path
