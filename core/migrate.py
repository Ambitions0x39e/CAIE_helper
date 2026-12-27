"""Turns a 2.x data directory into the 3.0 layout, once.

2.x keeps a paper's score on its ``data.csv`` row; 3.0 keeps scores in
``sittings.csv`` and leaves ``data.csv`` the files. Run it before any store is
created: a store writes an empty file when its own is missing.

Everything is read and validated before the first write. ``data.csv`` is
replaced last, and its old header is what asks for a migration, so one cut
short at any point is simply run again from the start.
"""
from __future__ import annotations

import csv
import itertools
import os
import shutil
import zipfile
import zlib
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from pydantic import ValidationError

from core.errors import describe
from core.models import AttemptRecord, ExportManifest, MistakeRecord, Sitting
from core.storage import (
    AttemptStore,
    ExportStore,
    MistakeStore,
    SittingStore,
    _cell,
    _nullable_dt,
    _nullable_float,
    _reading,
    _write_rows,
)

type _Row = Mapping[str, str | None]

_PAPER_COLUMNS = ["paper_id", "qp_path", "ms_path", "sent_to_gn"]
#: In the order they are replaced: ``data.csv`` last, as it marks the work done.
_TABLES = ["mistakes.csv", "attempts.csv", "sittings.csv", "data.csv"]

#: A run's mistakes and its paper's score were saved one after the other, each
#: with its own clock reading.
_SAME_RUN = timedelta(seconds=5)


@dataclass(frozen=True)
class _OldPaper:
    files: dict[str, str]
    done_at: datetime | None
    #: None for a paper with no score. Undated, its ``done_at`` is a stand-in.
    sitting: Sitting | None


def needs_migration(base: Path) -> bool:
    """Whether *base* holds a 2.x ``data.csv``: only 2.x has a status column."""
    path = base / "data.csv"
    if not path.is_file():
        return False
    # Bytes: a file in another encoding still has to be recognised here, for
    # ``migrate`` to refuse it by name.
    with path.open("rb") as fh:
        header = fh.readline().decode("utf-8", errors="replace")
    return "status" in (cell.strip() for cell in next(csv.reader([header]), []))


def migrate(base: Path) -> bool:
    """Migrate *base* if it is a 2.x directory; returns whether it was.

    Raises ``ValueError`` naming every row that cannot be carried over, or the
    export that cannot be opened, with nothing on disk touched.
    """
    if not needs_migration(base):
        return False

    papers = _load(base / "data.csv", _old_paper)
    attempts = _load(base / "attempts.csv", _attempt)
    mistakes = _load(base / "mistakes.csv", _mistake)

    dated = [p.sitting for p in papers if p.sitting and p.done_at]
    # With no date in the whole table, the file's own is the latest the scores
    # can be, and stays put when a migration is run again.
    earliest = min(
        (p.done_at for p in papers if p.done_at),
        default=datetime.fromtimestamp((base / "data.csv").stat().st_mtime, UTC),
    )
    sittings = [
        p.sitting if p.done_at else p.sitting.model_copy(update={"done_at": earliest})
        for p in papers if p.sitting
    ]
    exports = _graded_exports(_manifests(base / "exports"), attempts)
    sittings += exports

    by_export = {s.done_at: s.sitting_id for s in exports}

    def owner(row: AttemptRecord | MistakeRecord) -> str:
        if row.timestamp in by_export:
            return by_export[row.timestamp]
        near = [
            (abs(row.timestamp - s.done_at), s.sitting_id)
            for s in dated if s.source == row.paper_id
        ]
        gap, sitting_id = min(near, default=(timedelta.max, ""))
        return sitting_id if gap <= _SAME_RUN else ""

    # Every row is filed afresh: ids left by a run cut short point at sittings
    # that were never kept.
    attempts = [a.model_copy(update={"sitting_id": owner(a)}) for a in attempts]
    mistakes = [m.model_copy(update={"sitting_id": owner(m)}) for m in mistakes]

    _back_up(base)
    staged = {name: base / f"{name}.tmp" for name in _TABLES}
    MistakeStore(staged["mistakes.csv"]).save_all(mistakes)
    AttemptStore(staged["attempts.csv"]).save_all(attempts)
    SittingStore(staged["sittings.csv"]).save_all(sittings)
    _write_rows(staged["data.csv"], _PAPER_COLUMNS, [p.files for p in papers])
    for path in staged.values():
        _flush(path)
    for name, path in staged.items():
        os.replace(path, base / name)
    return True


def _load[T](path: Path, convert: Callable[[_Row], T]) -> list[T]:
    """Every row of *path* converted, or a ``ValueError`` naming each bad one.
    A missing file has no rows."""
    if not path.exists():
        return []
    try:
        with _reading(path) as fh:
            rows = list(csv.DictReader(fh))
    except (UnicodeDecodeError, csv.Error) as exc:
        raise ValueError(f"{path.name} 读不出来：{exc}") from exc
    records: list[T] = []
    errors: list[str] = []
    for n, row in enumerate(rows, 1):
        try:
            records.append(convert(row))
        # Not only ValueError: a blank mark is a TypeError from its validator,
        # and a date outside the platform's range an OSError or OverflowError.
        except (ValueError, TypeError, OSError, OverflowError) as exc:
            where = f"{_cell(row, 'paper_id')} {_cell(row, 'question_id')}".strip()
            errors.append(f"{path.name} 第 {n} 条 {where}：{_reason(exc)}")
    if errors:
        raise ValueError("\n".join(errors))
    return records


def _reason(exc: Exception) -> str:
    """What is wrong, led by the field when one is to blame."""
    field = exc.errors()[0]["loc"] if isinstance(exc, ValidationError) else ()
    return " ".join([*map(str, field), describe(exc)])


def _aware(when: datetime) -> datetime:
    """*when* with a timezone; 2.x wrote some times as bare local ones."""
    return when if when.tzinfo else when.astimezone()


def _old_paper(row: _Row) -> _OldPaper:
    files = {column: _cell(row, column) for column in _PAPER_COLUMNS}
    paper_id = files["paper_id"]
    if not paper_id:
        raise ValueError("没有卷号")
    status = _cell(row, "status")
    if status not in {"Pending", "Completed"}:
        raise ValueError(f"status 不是 Pending 或 Completed: {status!r}")
    when = _nullable_dt(_cell(row, "timestamp"))
    done_at = _aware(when) if when else None
    sitting = None
    if status == "Completed":
        sitting = Sitting.model_validate({
            "sitting_id": uuid4().hex,
            "kind": "paper",
            "source": paper_id,
            "title": paper_id,
            "done_at": done_at or datetime.max.replace(tzinfo=UTC),
            "score_raw": _nullable_float(_cell(row, "score_raw")),
            "score_total": _nullable_float(_cell(row, "score_total")),
        })
    return _OldPaper(files, done_at, sitting)


def _attempt(row: _Row) -> AttemptRecord:
    record = AttemptRecord.model_validate(AttemptStore._row_to_dict(row), strict=False)
    return record.model_copy(update={"timestamp": _aware(record.timestamp)})


def _mistake(row: _Row) -> MistakeRecord:
    record = MistakeRecord.model_validate(MistakeStore._row_to_dict(row), strict=False)
    return record.model_copy(update={"timestamp": _aware(record.timestamp)})


def _manifests(folder: Path) -> list[ExportManifest]:
    """Every export's manifest, or a ``ValueError`` naming what would not open.

    Not ``ExportStore.load_all``, which passes over a file that is only locked
    or offline: here that would lose the export's score for good.
    """
    if not folder.exists():
        return []
    store = ExportStore(folder)
    manifests: list[ExportManifest] = []
    path = folder
    try:
        # Not glob, which finds nothing in a folder it may not list.
        for path in sorted(folder.iterdir()):
            if path.suffix != ".cpd":
                continue
            try:
                manifests.append(store.read(path.stem))
            except (ValueError, KeyError, zipfile.BadZipFile, zlib.error, EOFError):
                # Damaged for good: refusing it would refuse every later start.
                continue
    except OSError as exc:
        raise ValueError(f"{path.name} 打不开：{describe(exc)}") from exc
    return manifests


def _graded_exports(
    manifests: list[ExportManifest], attempts: list[AttemptRecord],
) -> list[Sitting]:
    """A sitting per export handed back, scored from the attempts filed at its
    ``graded_at``. One whose attempts are worth no marks, or that has none, has
    no score to record."""
    sittings: list[Sitting] = []
    for manifest in manifests:
        if manifest.graded_at is None:
            continue
        graded_at = _aware(manifest.graded_at)
        own = [a for a in attempts if a.timestamp == graded_at]
        score_total = sum(a.max_score for a in own)
        if score_total == 0:
            continue
        try:
            sittings.append(Sitting(
                sitting_id=uuid4().hex,
                kind=manifest.kind,
                source=manifest.export_id,
                title=manifest.title,
                done_at=graded_at,
                score_raw=sum(a.score for a in own),
                score_total=score_total,
            ))
        except ValidationError as exc:
            papers = " ".join(sorted({a.paper_id for a in own}))
            raise ValueError(
                f"{manifest.export_id}.cpd {papers}：{_reason(exc)}"
            ) from exc
    return sittings


def _back_up(base: Path) -> None:
    """Copy the tables into the first free ``backup-2.x`` folder.

    Under another name until complete, so a folder called a backup is one.
    """
    staged = base / "backup-2.x.tmp"
    if staged.exists():
        shutil.rmtree(staged)
    staged.mkdir()
    for name in _TABLES:
        if (base / name).exists():
            shutil.copy2(base / name, staged / name)
            _flush(staged / name)
    names = itertools.chain(
        ["backup-2.x"], (f"backup-2.x-{n}" for n in itertools.count(2))
    )
    staged.rename(next(base / n for n in names if not (base / n).exists()))


def _flush(path: Path) -> None:
    """Force *path* to the disk. A rename can outlive a power cut that its
    file's contents did not, which would leave an empty table in place."""
    with path.open("r+b") as fh:
        os.fsync(fh.fileno())
