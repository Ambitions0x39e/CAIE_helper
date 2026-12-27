"""The rules for recording, editing and deleting a sitting.

A recorded score is a new sitting, unless it names an existing one. A graded
sitting's score is the sum of its attempt rows; only one with no rows takes a
typed total. A question has one row per ``(sitting_id, paper_id,
question_id)``, dated as its sitting is, so that the latest grading of a
question is that of the latest sitting. Rows with an empty ``sitting_id`` belong
to no sitting.

Every function reads and validates all it needs before its first write, so a
refused change leaves the three tables as they were. No row may name a
sitting that is not there, or nothing could delete it: a new sitting is written
before its rows, and a deleted one after them.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Literal, Self
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator, model_validator

from core.models import AttemptRecord, ErrorType, MistakeRecord, Sitting
from core.storage import AttemptStore, MistakeStore, SittingStore
from modules.marking.mistakes import retag

_GRADED_TOTAL = "批改过的作答，总分由各题相加"


@dataclass(frozen=True)
class Book:
    sittings: SittingStore
    attempts: AttemptStore
    mistakes: MistakeStore


def tidy_paper_id(typed: str) -> str:
    """The question paper id *typed* spells, or a ``ValueError``."""
    paper_id = typed.strip().lower()
    if not re.fullmatch(r"\d{4}_[msw]\d{2}_qp_\d{1,2}", paper_id, re.ASCII):
        raise ValueError(f"不是卷号: {paper_id!r}")
    return paper_id


class ScoreEntry(BaseModel):
    """A total typed in for a whole paper."""

    model_config = {"strict": True}

    paper_id: str
    score_raw: float = Field(ge=0, allow_inf_nan=False)
    score_total: float = Field(gt=0, allow_inf_nan=False)

    @field_validator("paper_id")
    @classmethod
    def paper_id_is_one(cls, v: str) -> str:
        return tidy_paper_id(v)

    @model_validator(mode="after")
    def raw_must_not_exceed_total(self) -> Self:
        if self.score_raw > self.score_total:
            raise ValueError(f"得分 {self.score_raw} 超过满分 {self.score_total}")
        return self


class QuestionEdit(BaseModel):
    """A change to one graded question; only the fields passed are applied."""

    model_config = {"strict": True, "extra": "forbid"}

    score: float | None = Field(default=None, allow_inf_nan=False)
    #: Passed as None, the question is untagged.
    topic_id: str | None = None
    error_type: ErrorType | None = None


type _Key = tuple[str, str, str]


def _key(row: AttemptRecord | MistakeRecord) -> _Key:
    return row.sitting_id, row.paper_id, row.question_id


def _revised[T: BaseModel](record: T, **changes: object) -> T:
    """*record* with *changes*, validated — ``model_copy`` skips validators."""
    return type(record).model_validate({**dict(record), **changes})


def _existing(book: Book, sitting_id: str) -> Sitting:
    sitting = book.sittings.get(sitting_id)
    if sitting is None:
        raise KeyError(f"sitting_id '{sitting_id}' not found in store")
    return sitting


def _is_graded(rows: Sequence[AttemptRecord], sitting_id: str) -> bool:
    return any(r.sitting_id == sitting_id for r in rows)


def _totals(rows: Sequence[AttemptRecord], sitting_id: str) -> dict[str, float]:
    own = [r for r in rows if r.sitting_id == sitting_id]
    return {
        "score_raw": sum(r.score for r in own),
        "score_total": sum(r.max_score for r in own),
    }


def on_day(day: date, clock: datetime) -> datetime:
    """*day* at *clock*'s local time of day, timezone-aware."""
    return datetime.combine(day, clock.astimezone().time()).astimezone()


def record_total(
    book: Book,
    *,
    paper_id: str,
    score_raw: float,
    score_total: float,
    done_at: datetime,
    answer_path: str = "",
    sitting_id: str | None = None,
) -> Sitting:
    """Record a whole paper's total. Naming a sitting replaces its total and
    keeps its ``done_at``; a graded one refuses."""
    old = book.sittings.get(sitting_id) if sitting_id else None
    if old and _is_graded(book.attempts.load_all(), old.sitting_id):
        raise ValueError(_GRADED_TOTAL)
    sitting = Sitting(
        sitting_id=old.sitting_id if old else uuid4().hex,
        kind="paper",
        source=paper_id,
        title=paper_id,
        done_at=old.done_at if old else done_at,
        score_raw=score_raw,
        score_total=score_total,
        answer_path=answer_path or (old.answer_path if old else ""),
    )
    book.sittings.put(sitting)
    return sitting


def _marking(row: AttemptRecord) -> dict[str, object]:
    """What *row* says of its question, without what it takes from its sitting:
    correcting the paper id or the day is no change to the marking. The topic's
    name follows the paper id's syllabus; the id alone says which topic."""
    return row.model_dump(
        exclude={"sitting_id", "paper_id", "timestamp", "topic_name"},
    )


def on_file(
    book: Book, sitting_id: str, attempts: Sequence[AttemptRecord],
) -> list[AttemptRecord]:
    """Those of *attempts* that the sitting's rows on file say the same as."""
    rows = {_key(r): _marking(r) for r in book.attempts.load_all()}
    return [
        a for a in attempts
        if rows.get((sitting_id, a.paper_id, a.question_id)) == _marking(a)
    ]


def _mistake_of(row: AttemptRecord, was: MistakeRecord | None) -> MistakeRecord:
    """The mistake row of a corrected question, *was* before the correction."""
    return MistakeRecord(
        paper_id=row.paper_id,
        question_id=row.question_id,
        topic_id=row.topic_id,
        topic_name=row.topic_name,
        score=row.score,
        max_score=row.max_score,
        comment=(was.comment if was else "") or row.comment,
        timestamp=was.timestamp if was else row.timestamp,
        sitting_id=row.sitting_id,
    )


def record_run(
    book: Book,
    *,
    kind: Literal["paper", "practice", "mistakes"],
    source: str,
    title: str,
    attempts: list[AttemptRecord],
    mistakes: list[MistakeRecord],
    expected: Sequence[tuple[str, str]],
    answer_path: str,
    now: datetime,
    sitting_id: str | None = None,
    again: bool = False,
    recorded: Sequence[AttemptRecord] = (),
) -> Sitting:
    """Record a confirmed grading run.

    Into an existing sitting, a question graded again replaces its rows and the
    others stay, except those a whole paper does not ask. ``expected`` is every
    (paper, question) there is to grade; those without a row are listed as
    missing. A typed total gives way to a complete grading only: part of one is
    a sitting of its own.

    ``again`` says that *sitting_id* is where this same run was recorded
    before, and ``recorded`` which rows it put there. A question the run still
    says the same of, but the sitting no longer does, was corrected on the
    sitting since, and stays as corrected.
    """
    # Read even for a new sitting: an unreadable table must stop the run here.
    sittings = book.sittings.load_all()
    old = next((s for s in sittings if s.sitting_id == sitting_id), None)
    old_attempts = book.attempts.load_all()
    old_mistakes = book.mistakes.load_all()

    # Not when recorded again: a write cut short can have left the run's own
    # sitting without rows, which looks the same as a typed total.
    if old and not again and not _is_graded(old_attempts, old.sitting_id):
        given = {(a.paper_id, a.question_id) for a in attempts}
        if not given.issuperset(expected):
            old = None
    sid = old.sitting_id if old else uuid4().hex
    done_at = old.done_at if old else now

    whole = kind == "paper"
    if old:
        # A sitting's rows carry its day, and a paper sitting's its paper id,
        # which may be corrected. Not only when ``old.source`` differs: a write
        # cut short leaves the sitting under the new id and rows under the old
        # one.
        follow: dict[str, object] = {"timestamp": done_at}
        if whole:
            follow["paper_id"] = source
            old = _revised(old, source=source, title=title)
        old_attempts = [
            _revised(r, **follow) if r.sitting_id == sid else r for r in old_attempts
        ]
        old_mistakes = [
            _revised(r, **follow) if r.sitting_id == sid else r for r in old_mistakes
        ]
    own = {_key(r): r for r in old_attempts if r.sitting_id == sid}
    was = {_key(r): r for r in old_mistakes if r.sitting_id == sid}

    # One row per question: of a question given twice, the last one counts.
    ours: dict[str, object] = {"sitting_id": sid, "timestamp": done_at}
    graded = {_key(r): r for r in (_revised(a, **ours) for a in attempts)}
    new_mistakes = {_key(r): r for r in (_revised(m, **ours) for m in mistakes)}
    last = {
        (sid, source if whole else r.paper_id, r.question_id): _marking(r)
        for r in recorded
    }
    for key, row in graded.items():
        there = own.get(key)
        if there and _marking(row) == last.get(key) != _marking(there):
            graded[key] = there
            new_mistakes[key] = _mistake_of(there, was.get(key))

    # The mark scheme can have been parsed again into other parts: "Q1" beside
    # "Q1a" and "Q1b" would count its marks twice. An export's never changes.
    asked = set(expected)

    def stays(r: AttemptRecord | MistakeRecord) -> bool:
        gone = (
            whole and r.sitting_id == sid
            and (r.paper_id, r.question_id) not in asked
        )
        return _key(r) not in graded and not gone

    # Keyed on the attempts, so a question now at full marks loses its mistake.
    all_attempts = [r for r in old_attempts if stays(r)]
    all_attempts += graded.values()
    all_mistakes = [r for r in old_mistakes if stays(r)]
    all_mistakes += [
        new_mistakes[k] for k, r in graded.items()
        if r.score < r.max_score and k in new_mistakes
    ]

    done = {(r.paper_id, r.question_id) for r in all_attempts if r.sitting_id == sid}
    sitting = Sitting.model_validate({
        "sitting_id": sid,
        "kind": old.kind if old else kind,
        "source": old.source if old else source,
        "title": old.title if old else title,
        "done_at": done_at,
        **_totals(all_attempts, sid),
        "missing": [f"{p}:{q}" for p, q in expected if (p, q) not in done],
        "answer_path": answer_path or (old.answer_path if old else ""),
    })

    # The sitting goes first: a write cut short (a CSV held open by Excel) then
    # leaves one the user can see and delete, not rows that nothing owns.
    book.sittings.put(sitting)
    book.attempts.save_all(all_attempts)
    book.mistakes.save_all(all_mistakes)
    return sitting


def edit(
    book: Book,
    sitting_id: str,
    *,
    day: date | None = None,
    score_raw: float | None = None,
    score_total: float | None = None,
) -> Sitting:
    """Move a sitting and its rows to another day, or retype the total of an
    ungraded one."""
    sitting = _existing(book, sitting_id)
    changes: dict[str, object] = {}
    if score_raw is not None or score_total is not None:
        if _is_graded(book.attempts.load_all(), sitting_id):
            raise ValueError(_GRADED_TOTAL)
        if score_raw is not None:
            changes["score_raw"] = score_raw
        if score_total is not None:
            changes["score_total"] = score_total
    if day is not None:
        changes["done_at"] = on_day(day, sitting.done_at)
    sitting = _revised(sitting, **changes)
    if day is not None:
        attempts = book.attempts.load_all()
        mistakes = book.mistakes.load_all()

        def moved[T: (AttemptRecord, MistakeRecord)](r: T) -> T:
            own = r.sitting_id == sitting_id
            return _revised(r, timestamp=sitting.done_at) if own else r

        # The sitting goes last: cut short, it still shows the old day, and
        # setting the day again finishes the move.
        book.attempts.save_all([moved(r) for r in attempts])
        book.mistakes.save_all([moved(r) for r in mistakes])
    book.sittings.put(sitting)
    return sitting


def edit_question(
    book: Book,
    sitting_id: str,
    paper_id: str,
    question_id: str,
    change: QuestionEdit,
    topics: Mapping[str, str] | None,
) -> Sitting:
    """Correct one graded question, and its mistake row and the total with it."""
    sitting = _existing(book, sitting_id)
    attempts = book.attempts.load_all()
    mistakes = book.mistakes.load_all()
    key = (sitting_id, paper_id, question_id)
    at = next((i for i, r in enumerate(attempts) if _key(r) == key), None)
    if at is None:
        raise KeyError(f"no graded question {paper_id} {question_id} in this sitting")

    row = attempts[at]
    passed = change.model_fields_set
    score = row.score if change.score is None else change.score
    error_type = change.error_type if "error_type" in passed else row.error_type
    row = _revised(
        row,
        score=score,
        # Full marks lost nothing to classify.
        error_type=error_type if score < row.max_score else None,
    )
    if "topic_id" in passed:
        row = retag(row, change.topic_id, topics)
    attempts[at] = row

    was = next((m for m in mistakes if _key(m) == key), None)
    spot = mistakes.index(was) if was else len(mistakes)
    mistakes = [m for m in mistakes if _key(m) != key]
    if row.score < row.max_score:
        mistakes.insert(spot, _mistake_of(row, was))

    sitting = _revised(sitting, **_totals(attempts, sitting_id))
    book.attempts.save_all(attempts)
    book.mistakes.save_all(mistakes)
    book.sittings.put(sitting)
    return sitting


def delete(book: Book, sitting_id: str) -> list[tuple[str, str]]:
    """Delete a sitting and its rows; returns the (paper, question) pairs that
    had one."""
    _existing(book, sitting_id)
    attempts = book.attempts.load_all()
    mistakes = book.mistakes.load_all()
    gone = [r for r in [*attempts, *mistakes] if r.sitting_id == sitting_id]
    book.attempts.save_all([r for r in attempts if r.sitting_id != sitting_id])
    book.mistakes.save_all([r for r in mistakes if r.sitting_id != sitting_id])
    book.sittings.delete(sitting_id)
    return list(dict.fromkeys((r.paper_id, r.question_id) for r in gone))
