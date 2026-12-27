from __future__ import annotations

import csv
import datetime
import json
import os
import re
import zipfile
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from typing import IO, Any

from pydantic import BaseModel, ValidationError

from core.models import (
    AttemptRecord,
    ExportManifest,
    MistakeRecord,
    PaperRecord,
    Sitting,
)
from core.settings import app_settings

# Canonical column order that matches PaperRecord fields + computed percentage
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


@contextmanager
def _reading(path: Path) -> Iterator[IO[str]]:
    with path.open("r", encoding="utf-8", newline="") as fh:
        yield fh


@contextmanager
def _writing(path: Path) -> Iterator[IO[str]]:
    with path.open("w", encoding="utf-8", newline="") as fh:
        yield fh


def _write_rows(
    path: Path, columns: list[str], rows: Sequence[Mapping[str, object]]
) -> None:
    with _writing(path) as fh:
        writer = csv.DictWriter(fh, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def _cell(row: Mapping[str, str | None], key: str) -> str:
    """One cell as a stripped string — blank for a missing or empty column."""
    return (row.get(key) or "").strip()


def _nullable_float(value: str) -> float | None:
    """``""`` → None, leaving the field's own validator to judge the blank.

    Never NaN: a blank cell parsed as NaN passes both the non-negative and the
    ``score <= max_score`` checks, since ``nan < 0`` and ``nan > max`` are both
    False — a mark that is silently neither too low nor too high. None cannot
    pass any of them.
    """
    return float(value) if value else None


def _nullable_dt(value: str) -> datetime.datetime | None:
    return datetime.datetime.fromisoformat(value) if value else None


def _json_list(value: str) -> list[object]:
    """A list cell; blank is the empty list."""
    return json.loads(value) if value else []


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
    """Read every row of *path* into *model*, or raise naming every bad row.

    All validation errors at once rather than silently dropping rows — same
    contract as ``CSVStore.load_all``.
    """
    records: list[T] = []
    errors: list[str] = []
    with _reading(path) as fh:
        for idx, row in enumerate(csv.DictReader(fh)):
            try:
                records.append(model.model_validate(to_dict(row), strict=False))
            except ValidationError as exc:
                errors.append(f"Row {idx}: {exc.error_count()} error(s) — {exc}")
    if errors:
        raise ValueError(
            f"{path.name} contains {len(errors)} invalid row(s):\n"
            + "\n".join(errors)
        )
    return records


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
        records: list[PaperRecord] = []
        errors: list[str] = []

        with _reading(self._path) as fh:
            for idx, row in enumerate(csv.DictReader(fh)):
                try:
                    records.append(
                        PaperRecord.model_validate(
                            self._row_to_dict(row), strict=False
                        )
                    )
                except ValidationError as exc:
                    errors.append(
                        f"Row {idx}: {exc.error_count()} error(s) — {exc}"
                    )

        if errors:
            # Surface all validation errors at once rather than silently dropping rows
            raise ValueError(
                f"data.csv contains {len(errors)} invalid row(s):\n"
                + "\n".join(errors)
            )

        return records

    def save_all(self, records: Sequence[PaperRecord]) -> None:
        """Validate and overwrite the entire CSV with the given records."""
        _write_rows(self._path, _COLUMNS, [self._record_to_row(r) for r in records])

    def append(self, record: PaperRecord) -> None:
        """Append a single validated record to the CSV."""
        existing = self.load_all()
        if any(r.paper_id == record.paper_id for r in existing):
            raise ValueError(f"{record.paper_id} 已经在库里了")
        existing.append(record)
        self.save_all(existing)

    def update(self, updated: PaperRecord) -> None:
        """Replace the row matching updated.paper_id."""
        records = self.load_all()
        for i, r in enumerate(records):
            if r.paper_id == updated.paper_id:
                records[i] = updated
                self.save_all(records)
                return
        raise KeyError(f"paper_id '{updated.paper_id}' not found in store")

    def delete(self, paper_id: str) -> None:
        """Remove the row with the given paper_id."""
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
            "status": _cell(row, "status"),
            "qp_path": _local_pdf(_cell(row, "qp_path")),
            "ms_path": _local_pdf(_cell(row, "ms_path")),
            "score_raw": _nullable_float(_cell(row, "score_raw")),
            "score_total": _nullable_float(_cell(row, "score_total")),
            "sent_to_gn": _cell(row, "sent_to_gn").lower() in {"true", "1", "yes"},
            "timestamp": _nullable_dt(_cell(row, "timestamp")),
        }

    @staticmethod
    def _record_to_row(record: PaperRecord) -> dict[str, Any]:
        """Serialize a PaperRecord to a flat dict of CSV cells."""
        return {
            "paper_id": record.paper_id,
            "status": record.status,
            "qp_path": record.qp_path,
            "ms_path": record.ms_path,
            "score_raw": record.score_raw,
            "score_total": record.score_total,
            "percentage": record.percentage,
            "sent_to_gn": record.sent_to_gn,
            "timestamp": record.timestamp.isoformat() if record.timestamp else None,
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
    methods are typed to ``PaperRecord``. Append-only by design: there is no
    ``update``, and re-grading a paper adds a second set of rows.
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

        Duplicates are allowed — see the class docs. One paper yields a dozen
        or so rows at once; appending them one at a time would reload and
        rewrite the file once per row.
        """
        if not records:
            return
        self.save_all([*self.load_all(), *records])

    def update_at(self, index: int, record: MistakeRecord) -> None:
        """Replace the row at *index* (its position in ``load_all``).

        By position rather than by key: append-only means a re-grade repeats
        the same (paper_id, question_id) pair, so nothing else identifies one
        row. The caller reads with ``load_all`` and writes back the index it
        got — which is exactly how the 错题本 tab already tracks its rows.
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

        Re-grades mean a (paper_id, question_id) pair can match several rows;
        every match goes.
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
            "score": _nullable_float(_cell(row, "score")),
            "max_score": _nullable_float(_cell(row, "max_score")),
            "comment": _cell(row, "comment"),
            "timestamp": datetime.datetime.fromisoformat(_cell(row, "timestamp")),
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
    be one it has to filter out everywhere. Append-only for the same reason
    as its sibling: a re-grade adds a second set of rows.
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
            "score": _nullable_float(_cell(row, "score")),
            "max_score": _nullable_float(_cell(row, "max_score")),
            "timestamp": datetime.datetime.fromisoformat(_cell(row, "timestamp")),
            "sitting_id": _cell(row, "sitting_id"),
            "comment": _cell(row, "comment"),
            "marks": _json_list(_cell(row, "marks")),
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
    """Every scored sitting — ``sittings.csv``, one row per ``sitting_id``."""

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
        for i, r in enumerate(records):
            if r.sitting_id == sitting.sitting_id:
                records[i] = sitting
                break
        else:
            records.append(sitting)
        self.save_all(records)

    def delete(self, sitting_id: str) -> None:
        records = self.load_all()
        kept = [r for r in records if r.sitting_id != sitting_id]
        if len(kept) == len(records):
            raise KeyError(f"sitting_id '{sitting_id}' not found in store")
        self.save_all(kept)

    @staticmethod
    def _row_to_dict(row: Mapping[str, str | None]) -> dict[str, object]:
        return {
            "sitting_id": _cell(row, "sitting_id"),
            "kind": _cell(row, "kind"),
            "source": _cell(row, "source"),
            "title": _cell(row, "title"),
            "done_at": datetime.datetime.fromisoformat(_cell(row, "done_at")),
            "score_raw": _nullable_float(_cell(row, "score_raw")),
            "score_total": _nullable_float(_cell(row, "score_total")),
            "missing": _json_list(_cell(row, "missing")),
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
            except (OSError, ValueError, KeyError, zipfile.BadZipFile):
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

    def mark_graded(self, export_id: str, when: datetime.datetime) -> None:
        manifest = self.read(export_id)
        self.write(
            manifest.model_copy(update={"graded_at": when}),
            self.blank_pdf(export_id),
        )
