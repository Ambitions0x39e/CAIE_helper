"""``data.csv`` keeps the columns 2.x reads, with each paper's latest score."""
from __future__ import annotations

import csv
import datetime
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from core.models import PaperRecord, Sitting
from core.storage import CSVStore, SittingStore

P1, P2 = "9702_s25_qp_21", "9709_w24_qp_12"
MAY = datetime.datetime(2026, 5, 1, 9, 0, tzinfo=datetime.UTC)
JUNE = datetime.datetime(2026, 6, 1, 9, 0, tzinfo=datetime.UTC)

UNSCORED = ("Pending", "", "", "", "")


def _sitting(sitting_id: str = "a1", **over: object) -> Sitting:
    return Sitting.model_validate({
        "sitting_id": sitting_id, "kind": "paper", "source": P1, "title": P1,
        "score_raw": 45.0, "score_total": 60.0, "done_at": MAY, **over,
    })


@pytest.fixture
def library(tmp_path: Path) -> CSVStore:
    store = CSVStore(tmp_path / "data.csv")
    store.save_all([PaperRecord(paper_id=P1), PaperRecord(paper_id=P2)])
    return store


@pytest.fixture
def sittings(tmp_path: Path, library: CSVStore) -> SittingStore:
    return SittingStore(tmp_path / "sittings.csv")


def _scores(base: Path) -> dict[str, tuple[str, ...]]:
    with (base / "data.csv").open(encoding="utf-8", newline="") as fh:
        return {
            r["paper_id"]: (
                r["status"], r["score_raw"], r["score_total"], r["percentage"],
                r["timestamp"],
            )
            for r in csv.DictReader(fh)
        }


def test_the_columns_are_the_ones_2x_reads(tmp_path: Path, library: CSVStore) -> None:
    header = (tmp_path / "data.csv").read_text("utf-8").splitlines()[0]
    assert header == (
        "paper_id,status,qp_path,ms_path,score_raw,score_total,percentage,"
        "sent_to_gn,timestamp"
    )
    assert _scores(tmp_path) == {P1: UNSCORED, P2: UNSCORED}


def test_the_latest_complete_paper_is_the_one_shown(
    tmp_path: Path, sittings: SittingStore,
) -> None:
    june = ("Completed", "50.0", "60.0", "83.33", JUNE.isoformat())
    sittings.put(_sitting("b2", score_raw=50.0, done_at=JUNE))
    sittings.put(_sitting("a1"))
    sittings.put(_sitting("c3", done_at=JUNE + (JUNE - MAY), missing=[f"{P1}:Q3"]))
    sittings.put(_sitting("d4", kind="practice", source="20260707-153012-practice"))
    assert _scores(tmp_path) == {P1: june, P2: UNSCORED}

    sittings.delete("b2")
    assert _scores(tmp_path)[P1] == (
        "Completed", "45.0", "60.0", "75.0", MAY.isoformat(),
    )
    sittings.delete("a1")
    assert _scores(tmp_path)[P1] == UNSCORED


def test_a_corrected_paper_id_moves_the_score(
    tmp_path: Path, sittings: SittingStore,
) -> None:
    sittings.put(_sitting())
    sittings.put(_sitting(source=P2, title=P2))
    assert _scores(tmp_path)[P1] == UNSCORED
    assert _scores(tmp_path)[P2][:2] == ("Completed", "45.0")


def test_changing_the_library_keeps_the_scores(
    tmp_path: Path, library: CSVStore, sittings: SittingStore,
) -> None:
    sittings.put(_sitting())
    before = _scores(tmp_path)[P1]
    library.update(PaperRecord(paper_id=P1, sent_to_gn=True))
    library.delete(P2)
    assert _scores(tmp_path) == {P1: before}

    library.delete(P1)
    library.append(PaperRecord(paper_id=P1))
    assert _scores(tmp_path) == {P1: before}


def test_a_locked_library_does_not_lose_the_score(
    tmp_path: Path, sittings: SittingStore, monkeypatch: pytest.MonkeyPatch,
) -> None:
    replace = os.replace

    def locked(src: str, dst: Path) -> None:
        if Path(dst).name == "data.csv":
            raise PermissionError(13, "Permission denied", str(dst))
        replace(src, dst)

    monkeypatch.setattr(os, "replace", locked)
    sittings.put(_sitting())
    assert [s.sitting_id for s in sittings.load_all()] == ["a1"]


def test_scoring_while_papers_are_added_loses_neither(
    tmp_path: Path, library: CSVStore, sittings: SittingStore,
) -> None:
    added = [f"9702_s{year}_qp_22" for year in range(10, 30)]

    def score() -> None:
        for n in range(20):
            sittings.put(_sitting(score_raw=float(n)))

    with ThreadPoolExecutor(2) as pool:
        scoring = pool.submit(score)
        for paper_id in added:
            library.append(PaperRecord(paper_id=paper_id))
        scoring.result()
    assert [r.paper_id for r in library.load_all()] == [P1, P2, *added]
    assert _scores(tmp_path)[P1][:2] == ("Completed", "19.0")
