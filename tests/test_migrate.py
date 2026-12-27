"""Tests for ``core.migrate`` — a 2.x data directory becoming a 3.0 one."""
from __future__ import annotations

import csv
import os
import shutil
import zipfile
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from core.migrate import _aware, migrate, needs_migration
from core.models import ExportManifest
from core.storage import (
    AttemptStore,
    CSVStore,
    ExportStore,
    MistakeStore,
    SittingStore,
)

P1, P2, UNDATED = "9702_s23_qp_21", "9702_w23_qp_22", "9709_s24_qp_41"
SENT, UNSENT = "9702_s25_qp_21", "9709_w24_qp_12"
DONE_1 = datetime(2026, 5, 3, 9, 0, 0, 123456, tzinfo=UTC)
DONE_2 = datetime(2026, 6, 1, 20, 15, tzinfo=UTC)
GRADED = datetime(2026, 7, 8, 12, 30, 5, 654321, tzinfo=UTC)
EXPORT, UNGRADED = "20260707-153012-practice", "20260709-101500-mistakes"

PAPERS = [
    [P1, "Completed", r"C:\pdfs\a.pdf", r"C:\ms\a.pdf", "45.0", "60.0", "75.0",
     "False", DONE_1.isoformat()],
    [SENT, "Pending", r"C:\pdfs\b.pdf", "", "", "", "", "True", ""],
    [P2, "Completed", "", "", "31.5", "60.0", "52.5", "True", DONE_2.isoformat()],
    [UNDATED, "Completed", "", "", "50.0", "75.0", "66.67", "False", ""],
    [UNSENT, "Pending", "", "", "", "", "", "False", ""],
]


def _write(path: Path, header: str, rows: list[list[str]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as fh:
        csv.writer(fh).writerows([header.split(","), *rows])


def _write_papers(base: Path, rows: list[list[str]]) -> None:
    _write(
        base / "data.csv",
        "paper_id,status,qp_path,ms_path,score_raw,score_total,percentage,"
        "sent_to_gn,timestamp",
        rows,
    )


def _naive(when: datetime) -> str:
    """Local wall-clock time without an offset."""
    return when.astimezone().replace(tzinfo=None).isoformat()


@pytest.fixture
def old(tmp_path: Path) -> Path:
    base = tmp_path / "data"
    base.mkdir()
    _write_papers(base, PAPERS)
    exports = ExportStore(base / "exports")
    for export_id, kind, graded_at in (
        (EXPORT, "practice", GRADED), (UNGRADED, "mistakes", None),
    ):
        exports.write(
            ExportManifest.model_validate({
                "export_id": export_id, "kind": kind, "title": f"9702 {kind}",
                "created_at": datetime(2026, 7, 7, 15, 30, 12),
                "questions": [], "papers": {}, "graded_at": graded_at,
            }),
            b"%PDF-blank",
        )
    _write(
        base / "attempts.csv",
        "paper_id,question_id,topic_id,topic_name,error_type,model_topic_id,"
        "model_error_type,score,max_score,timestamp",
        [
            [P1, "Q3a", "3.1", "Momentum", "slip", "3.2", "concept", "2.0", "5.0",
             GRADED.isoformat()],
            [P2, "Q4", "", "", "", "", "", "4.0", "4.0", GRADED.isoformat()],
        ],
    )
    _write(
        base / "mistakes.csv",
        "paper_id,question_id,topic_id,topic_name,score,max_score,comment,timestamp",
        [
            [P1, "Q3a", "3.1", "Momentum", "2.0", "5.0", "漏单位\n第二行",
             GRADED.isoformat()],
            [P1, "Q1", "", "", "0.0", "2.0", "",
             _naive(DONE_1 + timedelta(seconds=0.03))],
            [P1, "Q2", "", "", "1.0", "2.0", "",
             (DONE_1 + timedelta(seconds=6)).isoformat()],
            [P2, "Q1", "", "", "1.0", "2.0", "", DONE_1.isoformat()],
        ],
    )
    return base


def snapshot(base: Path) -> dict[str, bytes]:
    return {
        p.relative_to(base).as_posix(): p.read_bytes()
        for p in base.rglob("*") if p.is_file()
    }


def _paper_rows(base: Path) -> list[dict[str, str]]:
    with (base / "data.csv").open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def _content(base: Path) -> list[Any]:
    """The four tables, each ``sitting_id`` replaced by what it points at."""
    sittings = SittingStore(base / "sittings.csv").load_all()
    source = {s.sitting_id: s.source for s in sittings} | {"": ""}
    rows = [
        *sittings,
        *AttemptStore(base / "attempts.csv").load_all(),
        *MistakeStore(base / "mistakes.csv").load_all(),
    ]
    return [
        _paper_rows(base),
        [r.model_copy(update={"sitting_id": source[r.sitting_id]}) for r in rows],
    ]


def test_scores_become_sittings_and_papers_keep_only_files(old: Path) -> None:
    assert migrate(old) is True
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert Counter(s.kind for s in sittings) == {"paper": 3, "practice": 1}
    assert all(s.missing == [] for s in sittings)
    header = (old / "data.csv").read_text("utf-8").splitlines()[0]
    assert header == "paper_id,qp_path,ms_path,sent_to_gn"
    assert [list(r.values()) for r in _paper_rows(old)] == [
        [r[0], r[2], r[3], r[7]] for r in PAPERS
    ]
    scores = {
        s.source: (s.title, s.score_raw, s.score_total, s.done_at)
        for s in sittings if s.kind == "paper"
    }
    assert scores == {
        P1: (P1, 45.0, 60.0, DONE_1),
        P2: (P2, 31.5, 60.0, DONE_2),
        UNDATED: (UNDATED, 50.0, 75.0, DONE_1),
    }
    assert len({s.sitting_id for s in sittings}) == 4
    assert not list(old.glob("*.tmp"))


def test_an_undated_score_sorts_first(old: Path) -> None:
    migrate(old)
    sittings = SittingStore(old / "sittings.csv").load_all()
    undated = next(s for s in sittings if s.source == UNDATED)
    assert undated.done_at == DONE_1 == min(s.done_at for s in sittings)


def test_scores_with_no_date_anywhere_take_the_files_own(old: Path) -> None:
    _write_papers(old, [[*r[:8], ""] for r in PAPERS])
    os.utime(old / "data.csv", (DONE_2.timestamp(), DONE_2.timestamp()))
    migrate(old)
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert {s.done_at for s in sittings if s.kind == "paper"} == {DONE_2}


def test_the_graded_export_is_scored_from_its_attempts(old: Path) -> None:
    migrate(old)
    sittings = SittingStore(old / "sittings.csv").load_all()
    [practice] = [s for s in sittings if s.kind == "practice"]
    assert (practice.source, practice.title) == (EXPORT, "9702 practice")
    assert practice.done_at == GRADED
    assert (practice.score_raw, practice.score_total) == (6.0, 9.0)
    attempts = AttemptStore(old / "attempts.csv").load_all()
    assert [a.sitting_id for a in attempts] == [practice.sitting_id] * 2


def test_a_graded_export_with_no_attempts_is_not_a_sitting(old: Path) -> None:
    (old / "attempts.csv").unlink()
    migrate(old)
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert Counter(s.kind for s in sittings) == {"paper": 3}
    assert MistakeStore(old / "mistakes.csv").load_all()[0].sitting_id == ""


def test_a_graded_export_worth_no_marks_is_not_a_sitting(old: Path) -> None:
    path = old / "attempts.csv"
    text = path.read_text("utf-8").replace("2.0,5.0", "0,0").replace("4.0,4.0", "0,0")
    path.write_text(text, "utf-8", newline="")
    assert migrate(old) is True
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert Counter(s.kind for s in sittings) == {"paper": 3}
    assert [a.sitting_id for a in AttemptStore(path).load_all()] == ["", ""]


def test_an_export_that_cannot_be_opened_stops_the_migration(
    old: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = snapshot(old)
    opened = zipfile.ZipFile

    def locked(file: Any, *args: Any) -> zipfile.ZipFile:
        if Path(file).stem == EXPORT:
            raise PermissionError(13, "Permission denied", str(file))
        return opened(file, *args)

    with monkeypatch.context() as patched:
        patched.setattr(zipfile, "ZipFile", locked)
        with pytest.raises(ValueError, match=rf"{EXPORT}\.cpd"):
            migrate(old)
    assert snapshot(old) == before

    assert migrate(old) is True
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert Counter(s.kind for s in sittings) == {"paper": 3, "practice": 1}


def test_an_exports_folder_that_cannot_be_listed_stops_the_migration(
    old: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = snapshot(old)

    def denied(path: Path) -> Any:
        raise PermissionError(13, "Permission denied", str(path))

    with monkeypatch.context() as patched:
        patched.setattr(Path, "iterdir", denied)
        with pytest.raises(ValueError, match="exports"):
            migrate(old)
    assert snapshot(old) == before


@pytest.mark.parametrize("damage", ["not a zip", "no manifest", "bad manifest", "data"])
def test_a_corrupt_export_is_skipped(old: Path, damage: str) -> None:
    path = old / "exports" / f"{EXPORT}.cpd"
    if damage == "not a zip":
        path.write_bytes(b"not a zip")
    elif damage == "data":
        # The compressed manifest itself, past its 30-byte header and name.
        raw = bytearray(path.read_bytes())
        raw[43:63] = b"\xff" * 20
        path.write_bytes(raw)
    else:
        with zipfile.ZipFile(path, "w") as archive:
            if damage == "bad manifest":
                archive.writestr("manifest.json", "{}")
    assert migrate(old) is True
    sittings = SittingStore(old / "sittings.csv").load_all()
    assert Counter(s.kind for s in sittings) == {"paper": 3}
    attempts = AttemptStore(old / "attempts.csv").load_all()
    assert [a.sitting_id for a in attempts] == ["", ""]


def test_rows_are_filed_by_time(old: Path) -> None:
    migrate(old)
    sittings = SittingStore(old / "sittings.csv").load_all()
    ids = {s.source: s.sitting_id for s in sittings}
    after = MistakeStore(old / "mistakes.csv").load_all()
    assert [m.sitting_id for m in after] == [ids[EXPORT], ids[P1], "", ""]
    assert all(m.timestamp.tzinfo is not None for m in after)
    assert after[1].timestamp == DONE_1 + timedelta(seconds=0.03)


def test_filing_a_row_changes_nothing_else_in_it(old: Path) -> None:
    def rows() -> list[Any]:
        return [
            *AttemptStore(old / "attempts.csv").load_all(),
            *MistakeStore(old / "mistakes.csv").load_all(),
        ]

    before = rows()
    migrate(old)
    after = rows()
    assert [r.model_dump(exclude={"sitting_id"}) for r in after] == [
        r.model_dump(exclude={"sitting_id"}) | {"timestamp": _aware(r.timestamp)}
        for r in before
    ]


def test_running_it_again_does_nothing(old: Path) -> None:
    migrate(old)
    before = snapshot(old)
    assert migrate(old) is False and snapshot(old) == before


@pytest.mark.parametrize(
    "file", ["mistakes.csv", "attempts.csv", "sittings.csv", "data.csv"],
)
def test_a_crash_before_the_last_file_can_be_rerun(
    old: Path, monkeypatch: pytest.MonkeyPatch, file: str,
) -> None:
    original = {k: v for k, v in snapshot(old).items() if k.endswith(".csv")}
    clean = old.parent / "clean"
    shutil.copytree(old, clean)
    migrate(clean)

    replace = os.replace

    def crash(src: Any, dst: Any) -> None:
        if Path(dst).name == file:
            raise OSError("crashed")
        replace(src, dst)

    with monkeypatch.context() as patched:
        patched.setattr(os, "replace", crash)
        with pytest.raises(OSError, match="crashed"):
            migrate(old)
    assert needs_migration(old)

    assert migrate(old) is True
    assert _content(old) == _content(clean)
    assert snapshot(old / "backup-2.x") == original


def test_a_backup_cut_short_does_not_pass_for_one(
    old: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = snapshot(old)
    copy = shutil.copy2

    def full_disk(src: Any, dst: Any) -> None:
        if Path(src).name == "attempts.csv":
            raise OSError("disk full")
        copy(src, dst)

    with monkeypatch.context() as patched:
        patched.setattr(shutil, "copy2", full_disk)
        with pytest.raises(OSError, match="disk full"):
            migrate(old)
    assert not (old / "backup-2.x").exists()
    assert snapshot(old).items() >= before.items()
    assert migrate(old) is True
    assert sorted(p.name for p in old.glob("backup*")) == ["backup-2.x"]


def test_a_bad_row_changes_nothing(old: Path) -> None:
    rows = [list(r) for r in PAPERS]
    rows[0][4] = "61.0"
    _write_papers(old, rows)
    before = snapshot(old)
    with pytest.raises(ValueError, match=rf"{P1}.*61\.0.*60\.0"):
        migrate(old)
    assert snapshot(old) == before


@pytest.mark.parametrize(("column", "value"), [
    (1, "Done"), (4, ""), (4, "abc"), (4, "nan"), (5, "0"), (8, "2026/5/3 9:00"),
])
def test_an_unusable_cell_names_the_paper(old: Path, column: int, value: str) -> None:
    rows = [list(r) for r in PAPERS]
    rows[0][column] = value
    _write_papers(old, rows)
    before = snapshot(old)
    with pytest.raises(ValueError, match=P1):
        migrate(old)
    assert snapshot(old) == before


def test_a_bad_mistake_or_attempt_changes_nothing(old: Path) -> None:
    good = snapshot(old)
    for name in ("mistakes.csv", "attempts.csv"):
        (old / name).write_bytes(good[name].replace(b"2.0,5.0", b",5.0"))
        before = snapshot(old)
        with pytest.raises(ValueError, match=rf"{name}.*{P1} Q3a"):
            migrate(old)
        assert snapshot(old) == before
        (old / name).write_bytes(good[name])


def test_a_file_in_another_encoding_changes_nothing(old: Path) -> None:
    path = old / "mistakes.csv"
    path.write_bytes(path.read_text("utf-8").encode("gbk"))
    before = snapshot(old)
    with pytest.raises(ValueError, match="mistakes.csv"):
        migrate(old)
    assert snapshot(old) == before


def test_an_earlier_backup_is_never_overwritten(old: Path) -> None:
    migrate(old)
    first = snapshot(old / "backup-2.x")
    for path in (old / "backup-2.x").iterdir():
        shutil.copy2(path, old)
    extra = ["9702_m24_qp_22", "Completed", "", "", "40", "60", "", "False",
             DONE_2.isoformat()]
    _write_papers(old, [*PAPERS, extra])
    assert migrate(old) is True
    assert snapshot(old / "backup-2.x") == first
    assert (old / "backup-2.x-2" / "sittings.csv").exists()
    assert len(SittingStore(old / "sittings.csv").load_all()) == 5


def test_only_data_csv(old: Path) -> None:
    (old / "attempts.csv").unlink()
    (old / "mistakes.csv").unlink()
    shutil.rmtree(old / "exports")
    assert migrate(old) is True
    assert len(SittingStore(old / "sittings.csv").load_all()) == 3


def test_an_empty_directory_is_left_alone(tmp_path: Path) -> None:
    assert migrate(tmp_path) is False
    assert list(tmp_path.iterdir()) == []


@pytest.mark.xfail(strict=True, reason="PaperRecord 还带 status")
def test_a_fresh_install_is_left_alone(tmp_path: Path) -> None:
    CSVStore(tmp_path / "data.csv")
    assert migrate(tmp_path) is False
