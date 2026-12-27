"""Tests for ``modules.sittings`` — recording, editing and deleting a sitting."""
from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from core.models import AttemptRecord, MistakeRecord, Sitting
from core.storage import AttemptStore, MistakeStore, SittingStore
from modules.sittings import (
    Book,
    QuestionEdit,
    ScoreEntry,
    delete,
    edit,
    edit_question,
    record_run,
    record_total,
)

P = "9702_s25_qp_21"
NOW = datetime(2026, 10, 3, 14, 30, tzinfo=UTC)
ALL_SIX = {f"Q{n}": (10.0, 10.0) for n in range(1, 7)}


@pytest.fixture
def book(tmp_path: Path) -> Book:
    return Book(
        sittings=SittingStore(tmp_path / "sittings.csv"),
        attempts=AttemptStore(tmp_path / "attempts.csv"),
        mistakes=MistakeStore(tmp_path / "mistakes.csv"),
    )


def _attempt(
    q: str, score: float, max_score: float, paper: str = P, sitting_id: str = "",
) -> AttemptRecord:
    return AttemptRecord(
        paper_id=paper, question_id=q, score=score, max_score=max_score,
        error_type="slip" if score < max_score else None,
        comment="评语", timestamp=NOW, sitting_id=sitting_id,
    )


def _run(
    book: Book, scores: dict[str, tuple[float, float]], paper: str = P, **over: Any,
) -> Sitting:
    attempts = [_attempt(q, s, m, paper) for q, (s, m) in scores.items()]
    mistakes = [
        MistakeRecord(
            paper_id=paper, question_id=a.question_id, score=a.score,
            max_score=a.max_score, comment="评语", timestamp=NOW,
        )
        for a in attempts if a.score < a.max_score
    ]
    args: dict[str, Any] = {
        "kind": "paper", "source": paper, "title": paper,
        "attempts": attempts, "mistakes": mistakes,
        "expected": [(paper, f"Q{n}") for n in range(1, 7)],
        "answer_path": "", "now": NOW,
    }
    return record_run(book, **(args | over))


def _tables(book: Book) -> tuple[object, object, object]:
    return (
        book.sittings.load_all(), book.attempts.load_all(), book.mistakes.load_all(),
    )


def test_grading_one_question_leaves_the_earlier_score_alone(book: Book) -> None:
    first = record_total(book, paper_id=P, score_raw=45, score_total=60, done_at=NOW)
    second = _run(book, {"Q1": (9, 10)})
    stored = book.sittings.get(first.sitting_id)
    assert stored is not None and stored.score_raw == 45
    assert (second.score_raw, second.score_total, second.partial) == (9, 10, True)
    assert second.missing == [f"{P}:Q{n}" for n in range(2, 7)]


def test_every_recording_is_a_new_sitting_unless_it_names_one(book: Book) -> None:
    _run(book, ALL_SIX)
    b = _run(book, ALL_SIX)
    assert len(book.sittings.load_all()) == 2
    _run(book, ALL_SIX, sitting_id=b.sitting_id)
    assert len(book.sittings.load_all()) == 2


def test_grading_the_rest_fills_the_sitting_in(book: Book) -> None:
    s = _run(book, {"Q1": (9, 10)})
    done = _run(
        book, {f"Q{n}": (5, 10) for n in range(2, 7)}, sitting_id=s.sitting_id,
        now=NOW + timedelta(days=3),
    )
    assert (done.score_raw, done.score_total, done.missing) == (34, 60, [])
    assert done.done_at == s.done_at


def test_regrading_a_question_replaces_its_rows(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10)})
    _run(book, {"Q1": (10, 10)}, sitting_id=s.sitting_id)
    assert [a.score for a in book.attempts.load_all()] == [10]
    assert book.mistakes.load_all() == []


def test_rows_without_a_sitting_are_never_replaced(book: Book) -> None:
    book.attempts.append_many([_attempt("Q1", 1, 10, sitting_id="")])
    _run(book, {"Q1": (4, 10)})
    assert len(book.attempts.load_all()) == 2


def test_a_corrected_paper_id_moves_the_sitting(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10)})
    moved = _run(
        book, {"Q1": (4, 10)}, paper="9702_s25_qp_22", sitting_id=s.sitting_id,
    )
    assert (moved.source, moved.title) == ("9702_s25_qp_22",) * 2
    assert {a.paper_id for a in book.attempts.load_all()} == {"9702_s25_qp_22"}
    assert {m.paper_id for m in book.mistakes.load_all()} == {"9702_s25_qp_22"}


def test_a_sitting_deleted_meanwhile_is_recorded_as_a_new_one(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10)}, sitting_id="gone")
    assert s.sitting_id != "gone" and len(book.sittings.load_all()) == 1


def test_grading_wins_over_a_typed_total(book: Book) -> None:
    s = record_total(book, paper_id=P, score_raw=45, score_total=60, done_at=NOW)
    assert _run(book, ALL_SIX, sitting_id=s.sitting_id).score_total == 60
    before = _tables(book)
    with pytest.raises(ValueError):
        edit(book, s.sitting_id, score_raw=50, score_total=60)
    with pytest.raises(ValueError):
        record_total(
            book, paper_id=P, score_raw=50, score_total=60, done_at=NOW,
            sitting_id=s.sitting_id,
        )
    assert _tables(book) == before


def test_a_total_recorded_again_replaces_the_first(book: Book) -> None:
    s = record_total(book, paper_id=P, score_raw=30, score_total=40, done_at=NOW)
    again = record_total(
        book, paper_id="9702_s25_qp_11", score_raw=31, score_total=40,
        done_at=NOW + timedelta(hours=1), sitting_id=s.sitting_id,
    )
    assert len(book.sittings.load_all()) == 1
    assert (again.source, again.score_raw, again.done_at) == ("9702_s25_qp_11", 31, NOW)


def test_changing_the_day_keeps_the_score_and_the_clock(book: Book) -> None:
    s = record_total(book, paper_id=P, score_raw=45, score_total=60, done_at=NOW)
    e = edit(book, s.sitting_id, day=date(2026, 9, 1))
    assert e.score_raw == 45
    assert e.done_at.astimezone().date() == date(2026, 9, 1)
    assert e.done_at.astimezone().time() == NOW.astimezone().time()
    assert edit(book, s.sitting_id, score_raw=50, score_total=60).done_at == e.done_at


def test_editing_a_question_carries_through(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10), "Q2": (10, 10)})
    up = edit_question(book, s.sitting_id, P, "Q1", QuestionEdit(score=10), None)
    assert up.score_raw == 20 and book.mistakes.load_all() == []
    assert book.attempts.load_all()[0].error_type is None
    down = edit_question(book, s.sitting_id, P, "Q1", QuestionEdit(score=6), None)
    assert down.score_raw == 16
    assert [
        (m.question_id, m.score, m.comment) for m in book.mistakes.load_all()
    ] == [("Q1", 6, "评语")]
    edit_question(
        book, s.sitting_id, P, "Q1", QuestionEdit(topic_id="8"), {"8": "Kinetics"},
    )
    assert book.attempts.load_all()[0].topic_name == "Kinetics"
    assert book.mistakes.load_all()[0].topic_name == "Kinetics"


def test_a_score_above_the_maximum_changes_nothing(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10)})
    before = _tables(book)
    with pytest.raises(ValueError):
        edit_question(book, s.sitting_id, P, "Q1", QuestionEdit(score=11), None)
    assert _tables(book) == before


@pytest.mark.parametrize("table", ["sittings", "attempts", "mistakes"])
def test_an_unreadable_table_stops_the_write(
    book: Book, tmp_path: Path, table: str,
) -> None:
    (tmp_path / f"{table}.csv").write_text("paper_id\nx\n", encoding="utf-8")
    before = [p.read_bytes() for p in sorted(tmp_path.glob("*.csv"))]
    with pytest.raises(ValueError):
        _run(book, {"Q1": (4, 10)})
    assert [p.read_bytes() for p in sorted(tmp_path.glob("*.csv"))] == before


def test_a_write_cut_short_leaves_a_sitting_to_delete(
    book: Book, monkeypatch: pytest.MonkeyPatch,
) -> None:
    def locked(*_: object) -> None:
        raise PermissionError("locked")

    monkeypatch.setattr(book.mistakes, "save_all", locked)
    with pytest.raises(PermissionError):
        _run(book, {"Q1": (4, 10)})
    [sitting] = book.sittings.load_all()
    assert [a.sitting_id for a in book.attempts.load_all()] == [sitting.sitting_id]


@pytest.mark.parametrize("table", ["attempts", "mistakes"])
def test_a_cut_short_correction_can_be_retried(
    book: Book, monkeypatch: pytest.MonkeyPatch, table: str,
) -> None:
    s = _run(book, {"Q1": (4, 10)})
    fixed = "9702_s25_qp_22"

    def locked(*_: object) -> None:
        raise PermissionError("locked")

    with monkeypatch.context() as m:
        m.setattr(getattr(book, table), "save_all", locked)
        with pytest.raises(PermissionError):
            _run(book, {"Q1": (4, 10)}, paper=fixed, sitting_id=s.sitting_id)
    again = _run(book, {"Q1": (4, 10)}, paper=fixed, sitting_id=s.sitting_id)
    assert (again.score_raw, again.score_total) == (4, 10)
    assert [a.paper_id for a in book.attempts.load_all()] == [fixed]
    assert [r.paper_id for r in book.mistakes.load_all()] == [fixed]


def test_a_question_given_twice_counts_once(book: Book) -> None:
    s = _run(
        book, {}, attempts=[
            _attempt("Q1", 4, 10), _attempt("Q2", 5, 10), _attempt("Q1", 10, 10),
        ],
        mistakes=[
            MistakeRecord(
                paper_id=P, question_id="Q1", score=4, max_score=10, timestamp=NOW,
            ),
        ],
    )
    assert (s.score_raw, s.score_total) == (15, 20)
    assert [(a.question_id, a.score) for a in book.attempts.load_all()] == [
        ("Q1", 10), ("Q2", 5),
    ]
    assert book.mistakes.load_all() == []


def test_a_practice_sitting_spans_papers(book: Book) -> None:
    other = "9702_w24_qp_22"
    s = _run(
        book, {}, kind="practice", source="20261003-143000-practice", title="Kinetics",
        attempts=[_attempt("Q1", 4, 10), _attempt("Q1", 8, 10, paper=other)],
        expected=[(P, "Q1"), (other, "Q1"), (other, "Q2")],
    )
    assert (s.kind, s.source, s.title) == (
        "practice", "20261003-143000-practice", "Kinetics",
    )
    assert (s.score_raw, s.score_total, s.missing) == (12, 20, [f"{other}:Q2"])
    assert [a.paper_id for a in book.attempts.load_all()] == [P, other]


def test_an_export_keeps_every_row_it_has(book: Book) -> None:
    """Its questions are a snapshot, so none can have gone from it."""
    args: dict[str, Any] = {"kind": "practice", "source": "x", "title": "x"}
    s = _run(book, {"Q1": (4, 10)}, **args)
    _run(
        book, {"Q2": (5, 10)}, sitting_id=s.sitting_id, expected=[(P, "Q2")], **args,
    )
    assert [a.question_id for a in book.attempts.load_all()] == ["Q1", "Q2"]


def test_clearing_a_topic_and_reclassifying(book: Book) -> None:
    s = _run(book, {"Q1": (4, 10)})
    topics = {"8": "Kinetics"}
    edit_question(book, s.sitting_id, P, "Q1", QuestionEdit(topic_id="8"), topics)
    edit_question(book, s.sitting_id, P, "Q1", QuestionEdit(topic_id=None), topics)
    for row in (book.attempts.load_all()[0], book.mistakes.load_all()[0]):
        assert (row.topic_id, row.topic_name) == (None, None)
    edit_question(
        book, s.sitting_id, P, "Q1", QuestionEdit(error_type="concept"), None,
    )
    assert book.attempts.load_all()[0].error_type == "concept"
    assert [m.question_id for m in book.mistakes.load_all()] == ["Q1"]


def test_deleting_takes_only_its_own_rows(book: Book) -> None:
    a = _run(book, {"Q1": (4, 10)})
    b = _run(book, {"Q1": (5, 10)})
    assert delete(book, a.sitting_id) == [(P, "Q1")]
    assert [s.sitting_id for s in book.sittings.load_all()] == [b.sitting_id]
    assert [x.score for x in book.attempts.load_all()] == [5]
    assert [x.score for x in book.mistakes.load_all()] == [5]


def test_an_empty_id_deletes_nothing(book: Book) -> None:
    book.attempts.append_many([_attempt("Q1", 1, 10)])
    with pytest.raises(KeyError):
        delete(book, "")
    assert len(book.attempts.load_all()) == 1


@pytest.mark.parametrize("typed", [" 9702_S25_QP_21 ", "9702_s25_qp_1"])
def test_a_paper_id_is_tidied(typed: str) -> None:
    entry = ScoreEntry(paper_id=typed, score_raw=1, score_total=2)
    assert entry.paper_id == typed.strip().lower()


@pytest.mark.parametrize("typed", [
    "", "9702", "9702/21/M/J/25", "9702_s25_ms_21", "９７０２_s25_qp_21",
])
def test_something_that_is_not_a_paper_id_is_refused(typed: str) -> None:
    with pytest.raises(ValidationError):
        ScoreEntry(paper_id=typed, score_raw=1, score_total=2)
