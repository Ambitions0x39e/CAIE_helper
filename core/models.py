from __future__ import annotations

import datetime
from enum import StrEnum
from typing import Literal, Self, get_args

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    computed_field,
    field_validator,
    model_validator,
)


class PaperType(StrEnum):
    """Paper component type — determines parser, prompt, and UI workflow."""
    MATH = "math"
    PHYSICS = "physics"
    MCQ = "mcq"


#: How a question lost its marks — the grader's call, correctable on the
#: results page. Only meaningful below full marks.
type ErrorType = Literal["concept", "method", "slip", "misread", "wording", "blank"]
ERROR_TYPES: frozenset[str] = frozenset(get_args(ErrorType.__value__))


class MarkDetail(BaseModel):
    """One marking point of a question: awarded or not, and why."""

    code: str
    awarded: bool
    reason: str


class _GradedQuestion(BaseModel):
    """One question of one grading run: what it was worth and what it got."""

    model_config = {"strict": True}

    paper_id: str
    question_id: str
    topic_id: str | None = None
    topic_name: str | None = None
    score: float
    max_score: float
    timestamp: datetime.datetime
    #: The ``Sitting`` this row belongs to; "" when that is unknown.
    sitting_id: str = ""

    @field_validator("paper_id", "question_id")
    @classmethod
    def ids_must_be_non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("paper_id and question_id cannot be empty")
        return v

    @field_validator("score", "max_score", mode="before")
    @classmethod
    def marks_must_be_non_negative(cls, v: object) -> object:
        if not isinstance(v, (int, float)):
            raise TypeError(f"Expected a number, got {type(v).__name__}")
        if v < 0:
            raise ValueError("Mark values cannot be negative")
        return float(v)

    @model_validator(mode="after")
    def score_must_not_exceed_max(self) -> Self:
        if self.score > self.max_score:
            raise ValueError(
                f"score ({self.score}) cannot exceed max_score ({self.max_score})"
            )
        return self


class MistakeRecord(_GradedQuestion):
    """One question a grading run did not award full marks for.

    Append-only: re-grading a paper writes a second set of rows rather than
    replacing the first, and a question that later scores full marks does not
    remove its earlier row (see the design doc's Edge Cases).
    """

    comment: str = ""


class AttemptRecord(_GradedQuestion):
    """One graded question, full marks included — the denominator the
    mistake rows lack. Append-only, like ``MistakeRecord``.

    ``error_type`` is None at full marks, and for a lost mark the grader
    could not classify.

    ``model_topic_id`` / ``model_error_type`` are what the grader said before
    the student corrected it on the results page; where they differ from
    ``topic_id`` / ``error_type``, the student overruled the model.
    """

    error_type: ErrorType | None = None
    model_topic_id: str | None = None
    model_error_type: ErrorType | None = None
    comment: str = ""
    marks: list[MarkDetail] = []


class Sitting(BaseModel):
    """One scored attempt at a paper or an export — a row of ``sittings.csv``.

    There is no in-progress state: a row is a score.
    """

    model_config = {"strict": True}

    sitting_id: str
    kind: Literal["paper", "practice", "mistakes"]
    #: The paper_id for ``kind="paper"``, otherwise the export_id.
    source: str
    title: str
    #: Timezone-aware, so sittings always sort against each other.
    done_at: AwareDatetime
    score_raw: float = Field(ge=0, allow_inf_nan=False)
    score_total: float = Field(gt=0, allow_inf_nan=False)
    #: Questions that were not graded, ``"9702_s25_qp_21:Q3a"``.
    missing: list[str] = []
    #: The PDF handed in for grading, where it lies; it is not copied.
    answer_path: str = ""

    @computed_field  # type: ignore[prop-decorator]
    @property
    def percentage(self) -> float:
        return round(self.score_raw / self.score_total * 100, 2)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def partial(self) -> bool:
        return bool(self.missing)

    @model_validator(mode="after")
    def raw_must_not_exceed_total(self) -> Self:
        if self.score_raw > self.score_total:
            raise ValueError(
                f"score_raw ({self.score_raw}) cannot exceed "
                f"score_total ({self.score_total})"
            )
        return self


class PaperRecord(BaseModel):
    """Represents a single past paper entry in the tracker."""

    model_config = {"strict": True}

    paper_id: str
    status: Literal["Pending", "Completed"] = "Pending"
    qp_path: str = ""
    ms_path: str = ""
    score_raw: float | None = None
    score_total: float | None = None
    sent_to_gn: bool = False
    timestamp: datetime.datetime | None = None

    # ------------------------------------------------------------------
    # Computed
    # ------------------------------------------------------------------

    @computed_field  # type: ignore[prop-decorator]
    @property
    def percentage(self) -> float | None:
        if (
            self.score_raw is not None
            and self.score_total is not None
            and self.score_total > 0
        ):
            return round((self.score_raw / self.score_total) * 100, 2)
        return None

    # ------------------------------------------------------------------
    # Field validators
    # ------------------------------------------------------------------

    @field_validator("paper_id")
    @classmethod
    def paper_id_must_be_non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("paper_id cannot be empty or whitespace")
        return v

    @field_validator("score_raw", "score_total", mode="before")
    @classmethod
    def scores_must_be_non_negative(cls, v: object) -> object:
        if v is None:
            return v
        if not isinstance(v, (int, float)):
            raise TypeError(f"Expected a number, got {type(v).__name__}")
        if v < 0:
            raise ValueError("Score values cannot be negative")
        return float(v)

    @field_validator("qp_path", "ms_path")
    @classmethod
    def paths_strip(cls, v: str) -> str:
        return v.strip()

    # ------------------------------------------------------------------
    # Cross-field validators
    # ------------------------------------------------------------------

    @model_validator(mode="after")
    def completed_requires_scores(self) -> PaperRecord:
        """A Completed record must have both score fields populated."""
        if self.status == "Completed" and (
            self.score_raw is None or self.score_total is None
        ):
            raise ValueError(
                "status='Completed' requires both score_raw and score_total"
            )
        return self

    @model_validator(mode="after")
    def raw_must_not_exceed_total(self) -> PaperRecord:
        if (
            self.score_raw is not None
            and self.score_total is not None
            and self.score_raw > self.score_total
        ):
            raise ValueError(
                f"score_raw ({self.score_raw}) cannot exceed "
                f"score_total ({self.score_total})"
            )
        return self


# ---------------------------------------------------------------------------
# Export records (.cpd)
# ---------------------------------------------------------------------------


class ExportedQuestion(BaseModel):
    """One main question as it was laid out in an export's blank paper."""

    paper_id: str
    #: The main question, ``"Q3"``; the mark scheme's parts hang off it.
    question_id: str
    #: Pages of ``blank.pdf``, 1-based.
    pages: list[int]


class ExportedMark(BaseModel):
    """One mark scheme part, copied out of the parse at export time."""

    max_marks: int
    mark_scheme: str


class ExportedPaper(BaseModel):
    """What grading one paper's questions needs, frozen at export time."""

    #: None when the grading path could not be told; those questions cannot
    #: be graded when handed back.
    paper_type: PaperType | None = None
    topics: dict[str, str] | None = None
    #: Mark scheme part (``"Q3a"``) → its entry, for the exported questions
    #: only. None when the mark scheme was never parsed.
    ms: dict[str, ExportedMark] | None = None


class ExportManifest(BaseModel):
    """``manifest.json`` inside a ``.cpd``.

    A snapshot: handing the paper back, typesetting its answers and saving
    the blank paper again read only this, never the mark scheme cache or the
    syllabus, which may since have been re-parsed or re-imported.
    """

    export_id: str
    kind: Literal["practice", "mistakes"]
    title: str
    created_at: datetime.datetime
    questions: list[ExportedQuestion]
    papers: dict[str, ExportedPaper]
    graded_at: datetime.datetime | None = None
