"""A score typed in for a whole paper is checked before anything is written.

What is refused reaches the user as the message on the page, so the messages
are checked along with the refusals.
"""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from core.errors import describe
from modules.sittings import ScoreEntry


class TestScoreEntryValidation:
    @pytest.mark.parametrize(
        ("raw", "total", "message"),
        [
            (99, 50, "得分 99.0 超过满分 50.0"),
            (0, 0, "满分要大于 0"),
            (-1, 50, "得分不能小于 0"),
            (float("nan"), 50, "得分不是数字"),
            (None, 50, "得分不是数字"),
        ],
    )
    def test_an_impossible_score_is_refused_in_words(
        self, raw: float, total: float, message: str,
    ) -> None:
        with pytest.raises(ValidationError) as caught:
            ScoreEntry(paper_id="9709_s24_qp_12", score_raw=raw, score_total=total)
        assert describe(caught.value) == message

    def test_accepts_exactly_100_percent(self) -> None:
        entry = ScoreEntry(paper_id="9709_s24_qp_12", score_raw=50, score_total=50)
        assert entry.score_raw == entry.score_total
