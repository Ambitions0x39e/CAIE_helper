"""Tests for the js_api surface exposed to the webview.

The layer is deliberately thin, so what is worth testing is only what the
adapter itself owns:

* ``open_external`` — the one method that takes a string from the page and
  hands it to the OS.
* the shape every method returns — JS reads ``success`` and nothing else, so a
  validation failure has to arrive looking like an operation failure rather
  than as a rejected promise.
* JSON-serializability — a Pydantic model that reaches pywebview un-dumped
  fails at the bridge, far from the method that produced it.
"""
from __future__ import annotations

import base64
import datetime
import errno
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from pydantic import ValidationError

from app_web import main as host
from app_web.api import Api, _Analysis, _invalid, _notes_lock, _Run
from core.models import (
    AttemptRecord,
    ExportedPaper,
    ExportedQuestion,
    ExportManifest,
    MarkDetail,
    MistakeRecord,
    PaperType,
    Sitting,
)
from core.settings import GraderConfig, app_settings
from core.storage import (
    AttemptStore,
    CSVStore,
    ExportStore,
    MistakeStore,
    SittingStore,
)
from modules.marking.grader import QuestionResult
from modules.marking.ms_parser import PaperConfig, QuestionConfig
from modules.marking.sheet import GradeOutcome, Sheet
from modules.sittings import record_run
from modules.tutor import Ledger, Pattern, ledger_path


@pytest.fixture
def api(tmp_path) -> Api:
    """Stores under tmp_path and no note rewrite: a test that confirms a run
    must not append to the real ~/.cie_helper files, nor — on a machine whose
    .env holds grader credentials — call the model from a background thread."""
    a = Api()
    a._store = CSVStore(tmp_path / "data.csv")
    a._mistakes = MistakeStore(tmp_path / "mistakes.csv")
    a._attempts = AttemptStore(tmp_path / "attempts.csv")
    a._sittings = SittingStore(tmp_path / "sittings.csv")
    a._exports = ExportStore(tmp_path / "exports")
    a._refresh_notes_later = lambda *_: None  # type: ignore[method-assign]
    return a


def test_grading_type_reads_the_mark_scheme_file_name(api: Api) -> None:
    assert api.grading_type("/papers/9702_s25_ms_21.pdf") == "physics"
    assert api.grading_type("/papers/9702_s25_ms_11.pdf") == "mcq"
    assert api.grading_type("/uploads/scan.pdf") is None


def test_ping_round_trips(api: Api) -> None:
    assert api.ping() == "pong"


# -- startup -----------------------------------------------------------------


@pytest.fixture
def window(monkeypatch) -> dict[str, object]:
    """``main()`` with the window not opened: what it would have shown."""
    shown: dict[str, object] = {}
    monkeypatch.setattr(host, "prune_legacy_macos_app", lambda: None)
    monkeypatch.setattr(host, "_entry", lambda: "index.html")
    monkeypatch.setattr(host.sys, "platform", "win32")
    monkeypatch.setattr(
        host.webview, "create_window", lambda _title, **kw: shown.update(kw),
    )
    monkeypatch.setattr(host.webview, "start", lambda **_: None)
    return shown


def test_the_data_is_migrated_before_any_store_is_made(window, monkeypatch) -> None:
    order: list[object] = []
    monkeypatch.setattr(host, "migrate", order.append)
    monkeypatch.setattr(host, "Api", lambda: order.append("api") or "the api")

    host.main()

    assert order == [host.app_settings.base_dir, "api"]
    assert (window["url"], window["js_api"]) == ("index.html", "the api")
    assert window.get("html") is None


@pytest.mark.parametrize(
    ("exc", "said"),
    [
        (ValueError("data.csv 第 1 条 <b>：得分\n第二行"),
         "data.csv 第 1 条 &lt;b&gt;：得分\n第二行"),
        (PermissionError(13, "Permission denied", "data.csv"),
         "没有权限访问 data.csv"),
        (NotImplementedError("bad zip"), "bad zip"),
    ],
)
def test_data_that_cannot_be_migrated_is_shown_and_left_alone(
    window, monkeypatch, caplog, exc: Exception, said: str,
) -> None:
    def refuse(_base: Path) -> bool:
        raise exc

    monkeypatch.setattr(host, "migrate", refuse)
    monkeypatch.setattr(host, "Api", lambda: pytest.fail("a store was created"))

    host.main()

    assert said in window["html"]
    assert window.get("url") is None and window.get("js_api") is None
    assert caplog.records[-1].exc_info[1] is exc


# -- update ------------------------------------------------------------------


def test_install_update_only_fetches_what_the_last_check_found(
    api: Api, monkeypatch,
) -> None:
    from modules.updater import UpdateCheckResult

    assert api.install_update() == {"success": False, "error": "先检查更新"}

    started: list[str] = []

    def fake_start(name: str, _work: object) -> dict[str, bool]:
        started.append(name)
        return {"success": True}

    monkeypatch.setattr("app_web.api.start", fake_start)
    monkeypatch.setattr(api._updater, "check", lambda: UpdateCheckResult(
        success=True, update_available=True, download_url="https://x/setup.exe",
    ))
    api.check_update()
    assert api.install_update() == {"success": True}
    assert started == ["更新"]

    monkeypatch.setattr(api._updater, "check", lambda: UpdateCheckResult(success=True))
    api.check_update()
    assert api.install_update()["success"] is False


# -- open_external -----------------------------------------------------------


@pytest.mark.parametrize("url", ["http://x.test/a", "https://x.test/a"])
def test_open_external_accepts_web_urls(api: Api, url: str, monkeypatch) -> None:
    opened: list[str] = []
    monkeypatch.setattr("app_web.api.webbrowser.open", opened.append)
    assert api.open_external(url) is True
    assert opened == [url]


@pytest.mark.parametrize(
    "url",
    [
        "file:///C:/Windows/System32/calc.exe",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox",
        "",
        "not a url",
    ],
)
def test_open_external_refuses_everything_else(
    api: Api, url: str, monkeypatch,
) -> None:
    """A refused scheme must not reach the OS at all — returning False is not
    enough if webbrowser.open already ran."""
    monkeypatch.setattr(
        "app_web.api.webbrowser.open",
        lambda _: pytest.fail(f"handed {url!r} to the OS"),
    )
    assert api.open_external(url) is False


# -- the error channel -------------------------------------------------------


def test_a_bad_paper_id_comes_back_as_a_result_not_an_exception(api: Api) -> None:
    """JS reads `success`; it must not also have to catch a rejected promise."""
    out = api.download_paper("nonsense")
    assert out["success"] is False
    assert "卷号" in out["error"]


def test_a_bad_source_comes_back_the_same_way(api: Api) -> None:
    out = api.download_paper("9231_s22_qp_41", source="nowhere")
    assert out["success"] is False
    assert out["error"]


def test_the_default_source_is_a_source_the_backend_accepts(
    api: Api, monkeypatch,
) -> None:
    """The default has to survive DownloadRequest's strict Literal.

    `DownloadSource` is spelled "CIEFrank"/"PapaCambridge"; a lower-cased
    default validates fine in isolation and then rejects every real call.
    Nothing else here would notice — the other failure tests pass a bad
    paper_id, which fails first.
    """
    seen: list[str] = []
    monkeypatch.setattr(
        api._downloader, "download",
        lambda request, **_: seen.append(request.source) or _ok(request.paper_id),
    )
    out = api.download_paper("9231_s22_qp_41")
    assert out["success"] is True, out.get("error")
    assert seen == ["CIEFrank"]


def _ok(paper_id: str):
    from modules.downloader import DownloadResult

    return DownloadResult(success=True, paper_id=paper_id)


def test_invalid_unwraps_the_validators_own_message() -> None:
    """Pydantic prefixes a custom validator's message with "Value error, ";
    the user should see the sentence the validator actually wrote."""
    from modules.downloader import DownloadRequest

    with pytest.raises(ValidationError) as caught:
        DownloadRequest(paper_id="nonsense")
    assert _invalid(caught.value)["error"].startswith("卷号 'nonsense' 格式不对")


def test_a_sitting_that_is_not_there_is_said_in_words() -> None:
    exc = KeyError("sitting_id 'x' not found in store")
    assert _invalid(exc) == {"success": False, "error": "找不到这次作答"}


@pytest.mark.parametrize(
    ("exc", "said"),
    [
        (OSError(22, "Invalid argument"), "保存失败：文件读写出错"),
        (PermissionError(13, "Permission denied"), "保存失败：文件读写出错"),
        (OSError(errno.ENOSPC, "No space left"), "保存失败：磁盘空间不够"),
    ],
)
def test_a_file_error_with_no_file_is_said_in_words(exc: OSError, said: str) -> None:
    assert _invalid(exc) == {"success": False, "error": said}


# -- serializability ---------------------------------------------------------


def test_syllabuses_are_plain_json(api: Api) -> None:
    """Anything crossing the bridge must survive json.dumps — a Pydantic model
    returned un-dumped only fails once pywebview tries to serialize it."""
    out = api.syllabuses()
    assert isinstance(out, list)
    json.dumps(out)
    assert all(isinstance(entry["syllabus_id"], str) for entry in out)


def test_query_session_reports_a_bad_season_as_a_result(api: Api) -> None:
    out = api.query_session("9231", "2022", "z")
    assert out["success"] is False
    assert "考季" in out["error"]
    json.dumps(out)


# -- settings never hand secrets back ----------------------------------------


def test_mail_settings_omits_the_password(api: Api) -> None:
    """The form field is write-only. Sending the stored password back would put
    a live app password into the page's DOM for no functional gain — the user
    re-types it to change it, and leaves it alone otherwise."""
    out = api.mail_settings()
    assert not any("password" in k.lower() for k in out)
    assert "app_password" not in json.dumps(out).lower()


def test_grader_settings_omits_the_api_key(api: Api) -> None:
    out = api.grader_settings()
    assert "api_key" not in out
    assert "key" not in json.dumps(out).lower()


# -- mistake exports pick rows by position -----------------------------------


def _stub_mistakes(api: Api, count: int) -> list[MistakeRecord]:
    """Give the adapter a known store to select out of."""
    records = [
        MistakeRecord(
            paper_id="9702_s23_qp_11",
            question_id=str(i),
            score=0.0,
            max_score=2.0,
            comment="",
            timestamp=datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
        )
        for i in range(count)
    ]
    api._mistakes.load_all = lambda: list(records)  # type: ignore[method-assign]
    return records


def test_export_selection_is_by_position_and_stays_in_store_order(api: Api) -> None:
    """Positions, not paper+question: a re-grade repeats the same pair, so a
    key made of the two would pull both rows when the user ticked one."""
    records = _stub_mistakes(api, 4)
    assert api._chosen_mistakes([2, 0]) == [records[0], records[2]]


def test_export_selection_ignores_positions_the_store_does_not_have(api: Api) -> None:
    """The page holds its own copy of the list; a stale index must not raise
    across the bridge."""
    records = _stub_mistakes(api, 2)
    assert api._chosen_mistakes([-1, 1, 99]) == [records[1]]


def test_exporting_nothing_is_a_result_not_a_save_dialog(api: Api) -> None:
    _stub_mistakes(api, 2)
    for out in (
        api.export_mistakes_csv([]),
        api.export_mistakes_pdf([]),
        api.export_mistakes_answers([]),
    ):
        assert out["success"] is False
        assert "勾选" in out["error"]
        json.dumps(out)


# -- confirming a graded run -------------------------------------------------


_PAPER = "9701_s25_qp_22"


def _graded_run(api: Api) -> None:
    """Three questions, all tagged 7 by the model: two lost marks, one full."""
    topics = {"7": "Equilibria", "8": "Kinetics"}
    api._run = _Run(
        sheet=Sheet(kind="paper", pdf_path="answers.pdf", items=[]),
        paper_configs={},
        topics_of=lambda _: topics,
        title="",
        expected=[(_PAPER, q) for q in ("1", "2", "3")],
        results=[
            QuestionResult(question="1", marks=[], total=0, max=2, topic="7",
                           error_type="slip", paper_id=_PAPER),
            QuestionResult(question="2", marks=[], total=1, max=2, topic="7",
                           error_type="concept", paper_id=_PAPER),
            QuestionResult(question="3", marks=[], total=2, max=2, topic="7",
                           paper_id=_PAPER),
        ],
    )
    api.topics_for = lambda _: topics  # type: ignore[method-assign]


def _config(paper_id: str, answers: dict[str, str]) -> PaperConfig:
    return PaperConfig(
        paper_id=paper_id, total_marks=len(answers),
        questions={
            q: QuestionConfig(max_marks=1, mark_scheme=a) for q, a in answers.items()
        },
    )


def _locked(*_: object) -> None:
    raise PermissionError(13, "Permission denied", "attempts.csv")


def test_confirming_twice_is_one_sitting(api: Api) -> None:
    _graded_run(api)
    a = api.confirm_results(_PAPER)
    b = api.confirm_results(_PAPER, overrides={f"{_PAPER}:1": 2})
    assert a["sitting_id"] == b["sitting_id"]
    [sitting] = api.sittings()
    assert (sitting["source"], sitting["title"]) == (_PAPER, _PAPER)
    assert (sitting["score_raw"], sitting["score_total"]) == (5, 6)
    assert sitting["answer_path"] == "answers.pdf"
    json.dumps(sitting)


def test_two_clicks_at_once_are_one_sitting(api: Api, monkeypatch) -> None:
    def slow(*args, **kwargs):
        time.sleep(0.05)  # long enough for the second click to land inside
        return record_run(*args, **kwargs)

    monkeypatch.setattr("app_web.api.record_run", slow)
    _graded_run(api)
    with ThreadPoolExecutor(2) as pool:
        a, b = pool.map(lambda _: api.confirm_results(_PAPER), range(2))
    assert a["sitting_id"] == b["sitting_id"]
    assert len(api.sittings()) == 1 and len(api._attempts.load_all()) == 3


def test_scores_recorded_at_once_are_all_kept(api: Api) -> None:
    """The bridge calls each method on a thread of its own, and every one of
    these rewrites the same files."""
    _graded_run(api)

    def record(n: int) -> None:
        if n == 0:
            api.confirm_results(_PAPER)
        else:
            api.record_score("9702_s25_qp_21", n, 60, "2026-10-01")

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(record, range(12)))
    assert len(api.sittings()) == 12


def test_a_run_started_meanwhile_is_not_the_one_recorded(
    api: Api, monkeypatch,
) -> None:
    """The next run replaces ``_run`` while the last is still being saved."""
    _graded_run(api)
    old = api._run
    new = _Run(
        sheet=Sheet(kind="paper", pdf_path="next.pdf", items=[]), paper_configs={},
        topics_of=lambda _: None, title="", expected=[],
    )
    save = api._attempts.save_all

    def replaced(rows) -> None:
        api._run = new
        save(rows)

    monkeypatch.setattr(api._attempts, "save_all", replaced)
    out = api.confirm_results(_PAPER)

    assert out["success"] is True
    assert (old.sitting_id, new.sitting_id) == (out["sitting_id"], None)
    assert api.sittings()[0]["answer_path"] == "answers.pdf"
    assert api.confirm_results(_PAPER) == {
        "success": False, "error": "没有可确认的批改结果",
    }


@pytest.mark.parametrize(
    ("score", "said"),
    [(5, "1 得分 5.0 超过满分 2.0"), (-1, "分数不能小于 0"), (None, "分数不是数字")],
)
def test_a_score_above_the_maximum_writes_nothing(
    api: Api, score: float, said: str,
) -> None:
    _graded_run(api)
    out = api.confirm_results(_PAPER, overrides={f"{_PAPER}:1": score})
    assert out == {"success": False, "error": said}
    assert api.sittings() == [] == api._attempts.load_all() == api._mistakes.load_all()


@pytest.mark.parametrize("typed", ["", "9701/22/M/J/25"])
def test_a_run_is_recorded_only_under_a_paper_id(api: Api, typed: str) -> None:
    _graded_run(api)
    out = api.confirm_results(typed)
    assert out["success"] is False and "不是卷号" in out["error"]
    assert api.sittings() == []


def test_a_failed_question_makes_the_sitting_partial(api: Api) -> None:
    _graded_run(api)
    api._run.results.pop()
    api.confirm_results(_PAPER)
    assert api.sittings()[0]["missing"] == [f"{_PAPER}:3"]


def test_parsing_another_paper_does_not_change_the_run(api: Api) -> None:
    _graded_run(api)
    api._analysis = _Analysis(
        _config("9702/42/O/N/24", {"Q1": "x", "Q9": "y"}), None,
        PaperType.PHYSICS, "other.pdf",
    )
    api.confirm_results(_PAPER)
    assert api.sittings()[0]["source"] == _PAPER
    assert api.sittings()[0]["partial"] is False


def test_a_save_cut_short_is_finished_by_the_next_click(
    api: Api, monkeypatch,
) -> None:
    """The sitting is on file by the time the rows turn out to be locked."""
    _graded_run(api)
    with monkeypatch.context() as patched:
        patched.setattr(api._attempts, "save_all", _locked)
        out = api.confirm_results(_PAPER)
    assert out == {
        "success": False, "error": "保存失败：没有权限访问 attempts.csv",
    }
    assert api.confirm_results(_PAPER)["success"] is True
    assert len(api.sittings()) == 1
    assert {a.sitting_id for a in api._attempts.load_all()} == {
        api.sittings()[0]["sitting_id"],
    }


def test_an_unreadable_table_is_a_result(api: Api, tmp_path) -> None:
    _graded_run(api)
    (tmp_path / "mistakes.csv").write_text(
        "paper_id,question_id,score,max_score,timestamp\n"
        "9701_s25_qp_22,1,,2,2026-01-01T00:00:00+00:00\n", encoding="utf-8",
    )
    out = api.confirm_results(_PAPER)
    assert out["success"] is False
    assert "mistakes.csv" in out["error"] and "分数不是数字" in out["error"]
    assert api.sittings() == []


def test_a_note_that_cannot_be_written_does_not_fail_the_run(
    api: Api, monkeypatch,
) -> None:
    def broken(_: object) -> None:
        raise OSError("locked")

    _graded_run(api)
    monkeypatch.setattr(api, "_refresh_notes_later", broken)
    assert api.confirm_results(_PAPER)["success"] is True
    assert len(api.sittings()) == 1


def test_grading_starts_a_run_of_its_own(api: Api, monkeypatch) -> None:
    """What the mark scheme asks is what the run is measured against, not the
    questions sent to grade; a second run is a second sitting."""
    from core.settings import GraderConfig

    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr("app_web.api.start", lambda _n, work: work())
    monkeypatch.setattr("app_web.api.push", lambda _: None)
    monkeypatch.setattr("app_web.api.grade_sheet", lambda *, sheet, **_: GradeOutcome(
        results=[
            QuestionResult(question=i.question_id, paper_id=i.paper_id, marks=[],
                           total=1, max=1)
            for i in sheet.items
        ],
    ))
    api._analysis = _Analysis(
        _config("9701/22/M/J/25", {"Q1": "x", "Q2": "y"}), None,
        PaperType.PHYSICS, "answers.pdf",
    )
    for _ in range(2):
        api.start_grading(["Q1"])
        api.confirm_results("9701_s25_qp_23")

    assert [(s["source"], s["missing"]) for s in api.sittings()] == [
        ("9701_s25_qp_23", ["9701_s25_qp_23:Q2"]),
    ] * 2


# -- grading again -----------------------------------------------------------


class _Model:
    """Stands in for the grader's model: one mark for every question, except
    those in ``failing``, which raise. ``asked`` is every call it got."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.failing: set[str] = set()
        self.events: list[dict[str, object]] = []

    def __call__(self, *, question_id: str, **_: object) -> str:
        self.asked.append(question_id)
        if question_id in self.failing:
            raise RuntimeError("模型没有回答")
        return json.dumps({
            "question": question_id, "max": 1,
            "marks": [{"code": "B1", "awarded": True, "reason": "对"}],
        })

    def of_type(self, kind: str) -> list[dict[str, object]]:
        return [e for e in self.events if e["type"] == kind]


class _Renderer:
    def render_pages(self, *_: object) -> list[bytes]:
        return [b"png"]


_SIX = [f"Q{n}" for n in range(1, 7)]


@pytest.fixture
def model(api: Api, monkeypatch) -> _Model:
    """A six-question paper parsed, its jobs run inline."""
    from core.settings import GraderConfig

    m = _Model()
    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr(
        "app_web.api.start", lambda _n, work: work() or {"success": True},
    )
    monkeypatch.setattr("app_web.api.push", m.events.append)
    monkeypatch.setattr("app_web.api.LocalRenderer", _Renderer)
    monkeypatch.setattr("app_web.api.load_syllabus", lambda _: None)
    monkeypatch.setattr("app_web.api.fetch_syllabus", lambda _: None)
    monkeypatch.setattr(
        "app_web.api.collect_page_assignments", lambda _: dict.fromkeys(_SIX, [1]),
    )
    monkeypatch.setattr("modules.marking.sheet.grade_question", m)
    api._analysis = _Analysis(
        _config("9701/22/M/J/25", dict.fromkeys(_SIX, "B1")), None,
        PaperType.PHYSICS, "answers.pdf",
    )
    return m


def _graded(run: _Run | None) -> list[str]:
    assert run is not None
    return [r.question for r in run.results]


def test_retrying_asks_only_for_the_failed_question(api: Api, model: _Model) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    assert _graded(api._run) == ["Q1", "Q3", "Q4", "Q5", "Q6"]
    [first] = model.of_type("graded")
    assert [f["question"] for f in first["failures"]] == ["Q2"]

    model.failing = set()
    assert api.retry_grading([f"{_PAPER}:Q2"]) == {"success": True}

    assert len(model.asked) == 7 and model.asked[-1] == "Q2"
    assert _graded(api._run) == _SIX
    assert len(model.of_type("sheet")) == 1
    last = model.of_type("graded")[-1]
    assert [r["question"] for r in last["results"]] == _SIX
    assert last["failures"] == []


def test_a_retry_that_fails_can_be_tried_again(api: Api, model: _Model) -> None:
    model.failing = {"Q2", "Q5"}
    api.start_grading(_SIX)
    failed = [f"{_PAPER}:Q2", f"{_PAPER}:Q5"]

    model.failing = {"Q5"}
    api.retry_grading(failed)
    assert _graded(api._run) == ["Q1", "Q2", "Q3", "Q4", "Q6"]

    # A question that has a result keeps it when grading it again fails.
    model.failing = {"Q2"}
    api.retry_grading(failed)
    assert _graded(api._run) == _SIX


def test_retry_then_record_goes_into_the_same_sitting(
    api: Api, model: _Model,
) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    changed = {f"{_PAPER}:Q1": 0}
    a = api.confirm_results(_PAPER, overrides=changed)
    assert api.sittings()[0]["missing"] == [f"{_PAPER}:Q2"]

    model.failing = set()
    api.retry_grading([f"{_PAPER}:Q2"])
    b = api.confirm_results(_PAPER, overrides=changed)

    assert a["sitting_id"] == b["sitting_id"]
    [sitting] = api.sittings()
    assert sitting["missing"] == []
    assert (sitting["score_raw"], sitting["score_total"]) == (5, 6)
    rows = api._attempts.load_all()
    assert [(r.question_id, r.score) for r in rows] == [
        ("Q1", 0), *((q, 1) for q in _SIX[1:]),
    ]
    assert rows[0].marks[0].reason == "对"


def test_retry_without_a_run_is_a_result(api: Api) -> None:
    out = api.retry_grading([f"{_PAPER}:Q2"])
    assert out["success"] is False and out["error"]


def test_retrying_a_question_the_run_does_not_have_is_a_result(
    api: Api, model: _Model,
) -> None:
    api.start_grading(["Q1"])
    out = api.retry_grading([f"{_PAPER}:Q2"])
    assert out["success"] is False and out["error"]
    assert model.asked == ["Q1"]


def test_a_retry_waits_for_the_running_job(
    api: Api, model: _Model, monkeypatch,
) -> None:
    from app_web import jobs

    api.start_grading(_SIX)
    monkeypatch.setattr("app_web.api.start", jobs.start)
    monkeypatch.setattr(jobs, "_running", "批改")

    assert api.retry_grading([f"{_PAPER}:Q2"]) == {
        "success": False, "error": "批改 还在进行中，请稍候",
    }
    assert len(model.asked) == 6


def test_a_late_result_stays_in_its_own_run(
    api: Api, model: _Model, monkeypatch,
) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    old = api._run
    new = _Run(
        sheet=Sheet(kind="paper", pdf_path="next.pdf", items=[]), paper_configs={},
        topics_of=lambda _: None, title="", expected=[],
    )

    def replaced(**kwargs) -> str:
        api._run = new
        model.failing = set()
        return model(**kwargs)

    monkeypatch.setattr("modules.marking.sheet.grade_question", replaced)
    api.retry_grading([f"{_PAPER}:Q2"])

    assert (_graded(old), _graded(new)) == (_SIX, [])


def test_grading_from_a_sitting_writes_into_it(api: Api, model: _Model) -> None:
    api.start_grading(["Q1"])
    s = api.confirm_results(_PAPER)["sitting_id"]

    api.start_grading(["Q2"], sitting_id=s)
    assert api.confirm_results(_PAPER)["sitting_id"] == s

    [sitting] = api.sittings()
    assert sitting["missing"] == [f"{_PAPER}:{q}" for q in _SIX[2:]]
    assert [a.question_id for a in api._attempts.load_all()] == ["Q1", "Q2"]


def test_another_papers_sitting_is_not_written_into(
    api: Api, model: _Model,
) -> None:
    other = api.record_score("9702_s25_qp_21", 45, 60, "2026-10-01")["sitting_id"]
    [before] = api.sittings()

    api.start_grading(["Q2"], sitting_id=other)
    assert api.confirm_results(_PAPER)["sitting_id"] != other

    after = {s["sitting_id"]: s for s in api.sittings()}
    assert len(after) == 2 and after[other] == before


def _tables(tmp_path: Path) -> list[bytes]:
    return [
        (tmp_path / f"{name}.csv").read_bytes()
        for name in ("sittings", "attempts", "mistakes")
    ]


def test_typing_another_papers_id_leaves_the_requested_sitting_alone(
    api: Api, model: _Model, tmp_path,
) -> None:
    api.start_grading(["Q1", "Q3"])
    s = api.confirm_results(_PAPER, overrides={f"{_PAPER}:Q1": 0})["sitting_id"]
    before = _tables(tmp_path)

    api.start_grading(["Q2"], sitting_id=s)
    out = api.confirm_results("9701_w25_qp_22", overrides={f"{_PAPER}:Q2": 0})

    assert out["success"] is True and out["sitting_id"] != s
    after = _tables(tmp_path)
    # The new sitting's rows follow what was there, and nothing else changed.
    assert all(
        a.startswith(b) and len(a) > len(b)
        for a, b in zip(after, before, strict=True)
    )
    assert {x["sitting_id"]: x["source"] for x in api.sittings()} == {
        s: _PAPER, out["sitting_id"]: "9701_w25_qp_22",
    }


def test_the_confirmed_id_finds_the_sitting_the_mark_scheme_id_does_not(
    api: Api, model: _Model,
) -> None:
    """Recorded under a corrected id, the sitting is known by that one; the
    next confirm may correct it again, and moves it."""
    api.start_grading(["Q1"])
    s = api.confirm_results("9701_s25_qp_23")["sitting_id"]

    api.start_grading(["Q2"], sitting_id=s)
    assert api.confirm_results(" 9701_S25_QP_23 ")["sitting_id"] == s
    [sitting] = api.sittings()
    assert sitting["missing"] == [f"9701_s25_qp_23:{q}" for q in _SIX[2:]]

    assert api.confirm_results("9701_s25_qp_21")["sitting_id"] == s
    [sitting] = api.sittings()
    assert sitting["source"] == "9701_s25_qp_21"
    assert [
        (a.paper_id, a.question_id, a.sitting_id) for a in api._attempts.load_all()
    ] == [("9701_s25_qp_21", q, s) for q in ("Q1", "Q2")]


def test_a_save_cut_short_in_the_requested_sitting_is_finished_there(
    api: Api, model: _Model, monkeypatch,
) -> None:
    """Its total is written by then, so the run has recorded into it: an id
    corrected before the next click must not leave it without its rows."""
    api.start_grading(["Q1"])
    s = api.confirm_results(_PAPER)["sitting_id"]
    api.start_grading(["Q2"], sitting_id=s)
    with monkeypatch.context() as patched:
        patched.setattr(api._attempts, "save_all", _locked)
        assert api.confirm_results(_PAPER)["success"] is False

    assert api.confirm_results("9701_s25_qp_23")["sitting_id"] == s

    [sitting] = api.sittings()
    assert (sitting["source"], sitting["score_total"]) == ("9701_s25_qp_23", 2)
    assert len(api._attempts.load_all()) == 2


def test_a_sitting_deleted_before_the_confirm_is_a_new_one(
    api: Api, model: _Model,
) -> None:
    api.start_grading(["Q1"])
    s = api.confirm_results(_PAPER)["sitting_id"]
    api.start_grading(["Q2"], sitting_id=s)
    api._sittings.delete(s)

    out = api.confirm_results(_PAPER)

    [sitting] = api.sittings()
    assert out["sitting_id"] == sitting["sitting_id"] != s


def _scores(api: Api) -> list[tuple[str, str, float]]:
    return [(a.paper_id, a.question_id, a.score) for a in api._attempts.load_all()]


def test_questions_a_new_parse_no_longer_has_leave_the_sitting(
    api: Api, model: _Model, monkeypatch,
) -> None:
    """Q1 is Q1a and Q1b by the second parse: counted beside them, its marks
    would be in the total twice."""
    api.start_grading(["Q1", "Q2"])
    s = api.confirm_results(_PAPER, overrides={f"{_PAPER}:Q1": 0})["sitting_id"]
    assert [m.question_id for m in api._mistakes.load_all()] == ["Q1"]

    split = ["Q1a", "Q1b", "Q2"]
    monkeypatch.setattr(
        "app_web.api.collect_page_assignments", lambda _: dict.fromkeys(split, [1]),
    )
    api._analysis = _Analysis(
        _config("9701/22/M/J/25", dict.fromkeys(split, "B1")), None,
        PaperType.PHYSICS, "answers.pdf",
    )
    api.start_grading(["Q1a"], sitting_id=s)
    api.confirm_results(_PAPER)

    [sitting] = api.sittings()
    assert sitting["missing"] == [f"{_PAPER}:Q1b"]
    assert (sitting["score_raw"], sitting["score_total"]) == (2, 2)
    # Q2 was not graded again and is still asked, so its row stays.
    assert _scores(api) == [(_PAPER, "Q2", 1), (_PAPER, "Q1a", 1)]
    assert api._mistakes.load_all() == []


# -- recording a run again ---------------------------------------------------


@pytest.mark.parametrize("paper_id", [_PAPER, "9701_s25_qp_23"])
def test_recording_a_retry_keeps_what_was_corrected_on_the_sitting(
    api: Api, model: _Model, paper_id: str,
) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    s = api.confirm_results(_PAPER)["sitting_id"]
    assert api.edit_question(
        s, _PAPER, "Q1", {"score": 0, "topic_id": "8", "error_type": "slip"},
    ) == {"success": True}

    model.failing = set()
    api.retry_grading([f"{_PAPER}:Q2"])
    assert api.confirm_results(paper_id)["sitting_id"] == s

    [sitting] = api.sittings()
    assert (sitting["source"], sitting["missing"]) == (paper_id, [])
    assert (sitting["score_raw"], sitting["score_total"]) == (5, 6)
    assert _scores(api) == [(paper_id, "Q1", 0), *((paper_id, q, 1) for q in _SIX[1:])]
    first = api._attempts.load_all()[0]
    assert (first.topic_id, first.error_type) == ("8", "slip")
    assert [
        (m.paper_id, m.question_id, m.topic_id, m.score)
        for m in api._mistakes.load_all()
    ] == [(paper_id, "Q1", "8", 0)]


def test_a_score_retyped_on_the_results_page_beats_the_sittings(api: Api) -> None:
    _graded_run(api)
    s = api.confirm_results(_PAPER)["sitting_id"]
    api.edit_question(s, _PAPER, "1", {"score": 1})
    api.edit_question(s, _PAPER, "2", {"score": 0})

    api.confirm_results(_PAPER, overrides={f"{_PAPER}:1": 2})
    assert _scores(api) == [(_PAPER, "1", 2), (_PAPER, "2", 0), (_PAPER, "3", 2)]
    assert [m.question_id for m in api._mistakes.load_all()] == ["2"]

    # Recorded a third time with nothing new, both still stand.
    api.edit_question(s, _PAPER, "1", {"score": 1})
    api.confirm_results(_PAPER, overrides={f"{_PAPER}:1": 2})
    assert _scores(api) == [(_PAPER, "1", 1), (_PAPER, "2", 0), (_PAPER, "3", 2)]
    assert api.sittings()[0]["score_raw"] == 3


def test_a_recorded_sitting_that_was_deleted_is_recorded_whole(
    api: Api, model: _Model,
) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    s = api.confirm_results(_PAPER)["sitting_id"]
    api.delete_sitting(s)
    model.failing = set()
    api.retry_grading([f"{_PAPER}:Q2"])

    assert api.confirm_results(_PAPER)["sitting_id"] != s
    assert _scores(api) == [(_PAPER, q, 1) for q in _SIX]
    assert api.sittings()[0]["missing"] == []


@pytest.mark.parametrize("table", ["_attempts", "_mistakes"])
def test_a_second_save_cut_short_is_finished_and_keeps_corrections(
    api: Api, model: _Model, monkeypatch, table: str,
) -> None:
    model.failing = {"Q2"}
    api.start_grading(_SIX)
    s = api.confirm_results(_PAPER)["sitting_id"]
    api.edit_question(s, _PAPER, "Q1", {"score": 0})
    model.failing = set()
    api.retry_grading([f"{_PAPER}:Q2"])
    changed = {f"{_PAPER}:Q2": 0}
    with monkeypatch.context() as patched:
        patched.setattr(getattr(api, table), "save_all", _locked)
        assert api.confirm_results(_PAPER, overrides=changed)["success"] is False

    assert api.confirm_results(_PAPER, overrides=changed)["sitting_id"] == s

    assert _scores(api) == [
        (_PAPER, "Q1", 0), (_PAPER, "Q2", 0), *((_PAPER, q, 1) for q in _SIX[2:]),
    ]
    assert [m.question_id for m in api._mistakes.load_all()] == ["Q1", "Q2"]


def test_a_correction_made_after_a_save_was_cut_short_is_kept(
    api: Api, monkeypatch,
) -> None:
    """The attempts had reached the file, so the panel could correct one."""
    _graded_run(api)
    with monkeypatch.context() as patched:
        patched.setattr(api._mistakes, "save_all", _locked)
        api.confirm_results(_PAPER)
        [sitting] = api.sittings()
        # Cut short in its turn: the attempt is corrected, with no mistake row.
        api.edit_question(sitting["sitting_id"], _PAPER, "1", {"score": 1})

    assert api.confirm_results(_PAPER)["success"] is True

    assert _scores(api) == [(_PAPER, "1", 1), (_PAPER, "2", 1), (_PAPER, "3", 2)]
    assert [
        (m.question_id, m.score) for m in api._mistakes.load_all()
    ] == [("1", 1), ("2", 1)]
    assert api.sittings()[0]["score_raw"] == 4


# -- grading into a typed score ----------------------------------------------


def _typed(api: Api) -> dict[str, object]:
    api.record_score(_PAPER, 45, 60, "2026-01-01")
    [sitting] = api.sittings()
    return sitting


def test_part_of_a_paper_does_not_replace_a_typed_total(
    api: Api, model: _Model,
) -> None:
    """Nor does the rest of it, which goes where the first part went."""
    typed = _typed(api)
    model.failing = {"Q2"}
    api.start_grading(_SIX, sitting_id=typed["sitting_id"])
    graded = api.confirm_results(_PAPER)["sitting_id"]
    after = {s["sitting_id"]: s for s in api.sittings()}
    assert len(after) == 2 and after[typed["sitting_id"]] == typed
    assert after[graded]["missing"] == [f"{_PAPER}:Q2"]

    model.failing = set()
    api.retry_grading([f"{_PAPER}:Q2"])
    assert api.confirm_results(_PAPER)["sitting_id"] == graded
    after = {s["sitting_id"]: s for s in api.sittings()}
    assert len(after) == 2 and after[typed["sitting_id"]] == typed
    assert after[graded]["missing"] == []


def test_a_whole_paper_replaces_a_typed_total(api: Api, model: _Model) -> None:
    typed = _typed(api)
    api.start_grading(_SIX, sitting_id=typed["sitting_id"])
    assert api.confirm_results(_PAPER)["sitting_id"] == typed["sitting_id"]
    [sitting] = api.sittings()
    assert (sitting["score_raw"], sitting["score_total"]) == (6, 6)
    assert sitting["done_at"] == typed["done_at"]


def test_a_part_cut_short_beside_a_typed_total_is_finished_in_one_sitting(
    api: Api, model: _Model, monkeypatch,
) -> None:
    """Without its rows the new sitting looks like a typed total itself."""
    typed = _typed(api)
    api.start_grading(["Q1"], sitting_id=typed["sitting_id"])
    with monkeypatch.context() as patched:
        patched.setattr(api._attempts, "save_all", _locked)
        assert api.confirm_results(_PAPER)["success"] is False

    assert api.confirm_results(_PAPER)["success"] is True
    assert len(api.sittings()) == 2 and typed in api.sittings()
    assert len(api._attempts.load_all()) == 1


# -- which grading of a question is the latest -------------------------------


def _sat(api: Api, day: str, totals: dict[str, float]) -> str:
    """Record ``_graded_run`` done on *day*, with *totals* typed over it."""
    _graded_run(api)
    typed = {f"{_PAPER}:{q}": t for q, t in totals.items()}
    s = api.confirm_results(_PAPER, overrides=typed)["sitting_id"]
    assert api.edit_sitting(s, {"day": day}) == {"success": True}
    return s


def test_regrading_an_old_sitting_does_not_make_it_the_latest(api: Api) -> None:
    january = _sat(api, "2026-01-05", {})
    _sat(api, "2026-06-05", {"1": 2, "2": 2})
    assert api.weak_topics("9701", "2") == []

    _graded_run(api)
    assert api._run is not None
    api._run.requested = january
    assert api.confirm_results(_PAPER)["sitting_id"] == january

    assert api.weak_topics("9701", "2") == []
    [done_at] = {
        s.done_at for s in api._sittings.load_all() if s.sitting_id == january
    }
    rows = [*api._attempts.load_all(), *api._mistakes.load_all()]
    assert {r.timestamp for r in rows if r.sitting_id == january} == {done_at}


def test_moving_a_sitting_moves_its_rows(api: Api) -> None:
    lost = _sat(api, "2026-01-05", {})
    _sat(api, "2026-06-05", {"1": 2, "2": 2})
    assert api.weak_topics("9701", "2") == []

    api.edit_sitting(lost, {"day": "2026-07-05"})

    assert [t["topic_id"] for t in api.weak_topics("9701", "2")] == ["7"]


def test_the_note_goes_by_the_latest_sittings_comment(
    api: Api, monkeypatch,
) -> None:
    del api._refresh_notes_later  # the fixture's stub
    monkeypatch.setattr(
        "app_web.api.GraderConfig.try_load", lambda: GraderConfig(api_key="k"),
    )
    seen: list[object] = []
    monkeypatch.setattr(
        "app_web.api.refresh_notes",
        lambda config, records, comments, **_: seen.append(comments[_PAPER, "Q1"]),
    )
    at = datetime.datetime(2026, 6, 1, tzinfo=datetime.UTC)
    june = _mistake("Q1", "June's").model_copy(update={"timestamp": at})
    api._mistakes.save_all([june, _mistake("Q1", "January's")])

    api._refresh_notes_later([(_PAPER, "Q1")])
    _join_notes()

    assert seen == ["June's"]


# -- notes of questions a sitting no longer has ------------------------------


@pytest.mark.parametrize("sat_twice", [False, True])
def test_a_corrected_paper_id_takes_the_old_one_out_of_the_notes(
    api: Api, tmp_path, monkeypatch, sat_twice: bool,
) -> None:
    """Filed under both ids, one mistake would read as made in two papers. A
    question the old id still has in another sitting keeps its filing."""
    monkeypatch.setattr(app_settings, "base_dir", tmp_path)
    if sat_twice:
        _graded_sitting(api)
    _graded_sitting(api)
    path = ledger_path("9701", "2")
    path.parent.mkdir()
    other = ("9701_w24_qp_22", "1")
    path.write_text(Ledger(patterns=[
        Pattern(id="p1", topic_id="7", text="slip", hits=[(_PAPER, "1"), other]),
    ]).model_dump_json(), encoding="utf-8")

    assert api.confirm_results("9701_s25_qp_23")["success"] is True
    _join_notes()

    [pattern] = Ledger.model_validate_json(path.read_text(encoding="utf-8")).patterns
    assert pattern.hits == ([(_PAPER, "1"), other] if sat_twice else [other])


# -- typed scores ------------------------------------------------------------


def test_a_typed_score_needs_no_paper_in_the_library(api: Api) -> None:
    out = api.record_score("9702_S25_QP_21", 45, 60, "2026-10-01")
    s = api.sittings()[0]
    assert out == {"success": True, "sitting_id": s["sitting_id"]}
    assert (s["source"], s["percentage"], s["done_at"][:10]) == (
        "9702_s25_qp_21", 75.0, "2026-10-01",
    )
    assert api.papers() == []


@pytest.mark.parametrize(
    ("args", "said"),
    [
        (("9702_s25_qp_21", 61, 60, "2026-10-01"), "得分 61.0 超过满分 60.0"),
        (("9702_s25_qp_21", None, 60, "2026-10-01"), "得分不是数字"),
        (("9702", 45, 60, "2026-10-01"), "不是卷号: '9702'"),
        (("9702_s25_qp_21", 45, 60, "abc"), "日期不对：abc"),
        (("9702_s25_qp_21", 45, 60, ""), "日期不对："),
        (("9702_s25_qp_21", 45, 60, "2026-02-30"), "日期不对：2026-02-30"),
    ],
)
def test_a_bad_score_or_day_is_a_result(api: Api, args: tuple, said: str) -> None:
    assert api.record_score(*args) == {"success": False, "error": said}
    assert api.sittings() == []


def test_sittings_come_newest_first(api: Api) -> None:
    for day in ("2026-10-02", "2026-10-03", "2026-10-01"):
        api.record_score("9702_s25_qp_21", 45, 60, day)
    assert [s["done_at"][:10] for s in api.sittings()] == [
        "2026-10-03", "2026-10-02", "2026-10-01",
    ]


def test_the_trend_is_keyed_by_sitting(api: Api, monkeypatch) -> None:
    monkeypatch.setattr(
        api._grade_lines, "for_papers",
        lambda ids: {i: {"A*": 88.0, "A": 76.0, "B": 64.0, "C": 50.0} for i in ids},
    )
    ids = [
        api.record_score("9702_s25_qp_21", raw, 50, "2026-10-01")["sitting_id"]
        for raw in (25, 38, 50)
    ]
    out = api.trend(ids[:2])
    assert {k: p["position"] for k, p in out["points"].items()} == {
        ids[0]: 1.0, ids[1]: 3.0,
    }
    json.dumps(out)

    monkeypatch.setattr(api._sittings, "load_all", _locked)
    assert api.trend(ids) == {"points": {}, "progress": None}


# -- MCQ ---------------------------------------------------------------------


_KEY = {"Q1": "A", "Q2": "B"}


@pytest.fixture
def mcq(api: Api, monkeypatch) -> Api:
    """An MCQ paper parsed, its jobs run inline and every tick read as A."""
    from core.settings import GraderConfig

    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr("app_web.api.start", lambda _n, work: work())
    monkeypatch.setattr("app_web.api.push", lambda _: None)
    monkeypatch.setattr(
        "app_web.api.detect_student_answers",
        lambda *_a, **_k: ({"Q1": "A", "Q2": "A"}, []),
    )
    monkeypatch.setattr(api, "_parse_ms", lambda *_: _config("9702/11/M/J/25", _KEY))
    api.start_analysis("ms.pdf", "mcq")
    return api


def test_an_mcq_paper_confirmed_twice_is_one_sitting(mcq: Api) -> None:
    mcq.start_mcq_detection("ticked.pdf")
    a = mcq.confirm_mcq("9702_s25_qp_11")
    b = mcq.confirm_mcq("9702_s25_qp_11", {"Q2": "B"})

    assert a["sitting_id"] == b["sitting_id"]
    assert (a["score"], b["score"], b["total"]) == (1, 2, 2)
    [sitting] = mcq.sittings()
    assert (sitting["score_raw"], sitting["answer_path"]) == (2, "ticked.pdf")
    assert mcq._attempts.load_all() == []


def test_another_answer_paper_or_mark_scheme_is_another_sitting(mcq: Api) -> None:
    mcq.start_mcq_detection("first.pdf")
    mcq.confirm_mcq("9702_s25_qp_11")
    mcq.start_mcq_detection("second.pdf")
    mcq.confirm_mcq("9702_s25_qp_11")
    mcq.start_analysis("ms.pdf", "mcq")
    mcq.start_mcq_detection("second.pdf")
    mcq.confirm_mcq("9702_s25_qp_11")
    assert len(mcq.sittings()) == 3


def test_an_mcq_paper_opened_from_a_sitting_writes_into_it(mcq: Api) -> None:
    paper = "9702_s25_qp_11"
    s, later = (
        mcq.record_score(paper, 0, 2, day)["sitting_id"]
        for day in ("2026-10-01", "2026-10-02")
    )
    mcq.start_mcq_detection("ticked.pdf")

    assert mcq.confirm_mcq(paper, None, s)["sitting_id"] == s
    # The score is in a sitting by now: the next click corrects that one.
    assert mcq.confirm_mcq(paper, {"Q2": "B"}, later)["sitting_id"] == s

    assert {x["sitting_id"]: x["score_raw"] for x in mcq.sittings()} == {
        s: 2, later: 0,
    }


def test_an_mcq_score_does_not_go_into_another_papers_sitting(mcq: Api) -> None:
    other = mcq.record_score("9702_s25_qp_12", 30, 40, "2026-10-01")["sitting_id"]
    [before] = mcq.sittings()
    mcq.start_mcq_detection("ticked.pdf")

    assert mcq.confirm_mcq("9702_s25_qp_11", None, other)["sitting_id"] != other

    after = {s["sitting_id"]: s for s in mcq.sittings()}
    assert len(after) == 2 and after[other] == before


def test_an_mcq_sitting_is_picked_by_the_confirmed_id(mcq: Api) -> None:
    """The mark scheme says 11; the sitting was recorded as 13."""
    s = mcq.record_score("9702_s25_qp_13", 0, 2, "2026-10-01")["sitting_id"]
    mcq.start_mcq_detection("ticked.pdf")

    assert mcq.confirm_mcq(" 9702_S25_QP_13 ", None, s)["sitting_id"] == s
    assert mcq.confirm_mcq("9702_s25_qp_12", None, s)["sitting_id"] == s

    [sitting] = mcq.sittings()
    assert (sitting["source"], sitting["score_raw"]) == ("9702_s25_qp_12", 1)


def test_the_last_papers_ticks_do_not_score_this_one(mcq: Api) -> None:
    mcq.start_mcq_detection("ticked.pdf")
    mcq.start_analysis("ms.pdf", "mcq")
    assert mcq.score_mcq()["score"] == 0
    assert mcq.confirm_mcq("9702_s25_qp_11") == {
        "success": False, "error": "还没有识别答案",
    }
    assert mcq.sittings() == []


def test_an_mcq_score_that_cannot_be_recorded_is_a_result(mcq: Api) -> None:
    mcq.start_mcq_detection("ticked.pdf")
    out = mcq.confirm_mcq("9702/11")
    assert out == {"success": False, "error": "不是卷号: '9702/11'"}
    assert mcq.sittings() == []


def test_a_topic_picked_on_the_results_page_is_what_both_rows_are_filed_under(
    api: Api,
) -> None:
    """The student's pick wins over the model's; None means 未分类; a question
    they left alone keeps the model's tag."""
    _graded_run(api)

    out = api.confirm_results(
        _PAPER, topic_overrides={f"{_PAPER}:1": "8", f"{_PAPER}:2": None},
    )

    assert out["success"] is True
    assert [(r.question_id, r.topic_name) for r in api._mistakes.load_all()] == [
        ("1", "Kinetics"),
        ("2", None),
    ]
    assert [(r.question_id, r.topic_name) for r in api._attempts.load_all()] == [
        ("1", "Kinetics"),
        ("2", None),
        ("3", "Equilibria"),
    ]


def test_every_question_becomes_an_attempt_with_the_picked_error_type(
    api: Api,
) -> None:
    """Full marks included; a picked error type wins; one the page made up is
    ignored rather than failing the confirm after the score was written."""
    _graded_run(api)

    out = api.confirm_results(
        _PAPER, error_overrides={f"{_PAPER}:1": "misread", f"{_PAPER}:2": "nonsense"},
    )

    assert out["success"] is True
    assert [
        (a.question_id, a.error_type, a.model_error_type)
        for a in api._attempts.load_all()
    ] == [
        ("1", "misread", "slip"),
        ("2", "concept", "concept"),
        ("3", None, None),
    ]


def _attempt(
    question: str, topic: str | None, score: float, paper: str = _PAPER,
) -> AttemptRecord:
    return AttemptRecord(
        paper_id=paper, question_id=question, topic_id=topic,
        topic_name=f"topic {topic}" if topic else None,
        score=score, max_score=4,
        timestamp=datetime.datetime(2026, 9, 1, tzinfo=datetime.UTC),
    )


def test_weak_topics_are_the_three_worst(api: Api) -> None:
    """Worst first; losses filed under no topic are not one to practise."""
    api._attempts.save_all([
        _attempt("Q1", "1", 3),
        _attempt("Q2", "2", 0),
        _attempt("Q3", "3", 2),
        _attempt("Q4", "4", 1),
        _attempt("Q5", None, 0),
        _attempt("Q6", "6", 0, paper="9701_s25_qp_42"),
    ])

    assert api.weak_topics("9701", "2") == [
        {"topic_id": "2", "topic_name": "topic 2", "loss_rate": 1.0},
        {"topic_id": "4", "topic_name": "topic 4", "loss_rate": 0.75},
        {"topic_id": "3", "topic_name": "topic 3", "loss_rate": 0.5},
    ]


def test_a_topic_with_nothing_lost_is_not_weak(api: Api) -> None:
    api._attempts.save_all([_attempt("Q1", "1", 4), _attempt("Q2", "2", 3)])

    assert [t["topic_id"] for t in api.weak_topics("9701", "2")] == ["2"]


def test_a_topic_the_syllabus_does_not_list_takes_no_place(api: Api) -> None:
    """The grader can answer with an id of its own: it is stored without a
    name, and 专项练习 has nothing to tick for it."""
    unlisted = _attempt("Q1", "99", 0).model_copy(update={"topic_name": None})
    api._attempts.save_all([
        unlisted,
        _attempt("Q2", "2", 0),
        _attempt("Q3", "3", 1),
        _attempt("Q4", "4", 2),
    ])

    assert [t["topic_id"] for t in api.weak_topics("9701", "2")] == ["2", "3", "4"]


def test_a_component_with_no_attempts_has_none(api: Api) -> None:
    assert api.weak_topics("9701", "2") == []

    api._attempts.save_all([_attempt("Q1", "1", 0)])

    assert api.weak_topics("9701", "4") == []
    assert api.weak_topics("", "?") == []


def test_retagging_a_mistake_retags_its_attempts(api: Api) -> None:
    _graded_run(api)
    api.confirm_results("9701_s25_qp_22")

    api.retag_mistake("9701_s25_qp_22", "2", "8")

    assert [(a.question_id, a.topic_name) for a in api._attempts.load_all()] == [
        ("1", "Equilibria"),
        ("2", "Kinetics"),
        ("3", "Equilibria"),
    ]


@pytest.mark.parametrize("step", ["load_all", "save_all"])
def test_a_retag_that_cannot_be_saved_is_a_result(
    api: Api, monkeypatch, step: str,
) -> None:
    """An unreadable attempts table is found before the mistakes are written."""
    _graded_run(api)
    api.confirm_results(_PAPER)
    before = api._mistakes.load_all()
    with monkeypatch.context() as patched:
        patched.setattr(api._attempts, step, _locked)
        out = api.retag_mistake(_PAPER, "2", "8")
    assert out == {
        "success": False, "error": "保存失败：没有权限访问 attempts.csv",
    }
    if step == "load_all":
        assert api._mistakes.load_all() == before
    assert api.retag_mistake(_PAPER, "2", "8") == {"success": True}


def test_a_confirmed_run_rewrites_its_components_note(
    tmp_path, monkeypatch,
) -> None:
    """Off the calling thread, with every attempt row and every grader
    comment — the ledger may have older papers to file too."""
    import threading

    from core.settings import GraderConfig

    a = Api()
    a._mistakes = MistakeStore(tmp_path / "mistakes.csv")
    a._attempts = AttemptStore(tmp_path / "attempts.csv")
    a._sittings = SittingStore(tmp_path / "sittings.csv")
    _graded_run(a)
    monkeypatch.setattr(
        "app_web.api.GraderConfig.try_load", lambda: GraderConfig(api_key="k"),
    )
    calls: list[dict[str, object]] = []
    monkeypatch.setattr(
        "app_web.api.refresh_notes",
        lambda config, records, comments, **kw: calls.append(
            {"rows": [r.question_id for r in records], "comments": comments, **kw}
        ),
    )

    a.confirm_results("9701_s25_qp_22")
    for t in threading.enumerate():
        if t.name == "tutor-notes":
            t.join(timeout=5)

    assert len(calls) == 1
    assert calls[0]["rows"] == ["1", "2", "3"]
    assert set(calls[0]["comments"]) == {  # type: ignore[arg-type]
        ("9701_s25_qp_22", "1"), ("9701_s25_qp_22", "2"),
    }
    assert (calls[0]["subject_id"], calls[0]["component"]) == ("9701", "2")
    assert calls[0]["questions"] == [(_PAPER, "1"), (_PAPER, "2"), (_PAPER, "3")]


@pytest.mark.parametrize(
    "cover_id,expected",
    [
        ("9231/43/M/J/23", "9231_s23_qp_43"),
        ("9702/21/O/N/24", "9702_w24_qp_21"),
        ("9709/12/F/M/25", "9709_m25_qp_12"),
        ("9231/43", "9231/43"),
        ("", ""),
    ],
)
def test_the_analysis_is_keyed_by_the_downloaded_id(
    api: Api, monkeypatch, cover_id: str, expected: str,
) -> None:
    """The store, the syllabus topics and the tutor notes all key on
    ``9231_s23_qp_43``; a run under the cover's "9231/43/M/J/23" got no
    topics and could not be confirmed. An id that doesn't convert passes
    through as it is."""
    from modules.marking.ms_parser import PaperConfig

    monkeypatch.setattr("app_web.api.push", lambda _: None)
    monkeypatch.setattr("app_web.api.start", lambda _, work: work())
    monkeypatch.setattr(
        api, "_parse_ms",
        lambda *_: PaperConfig(paper_id=cover_id, total_marks=50, questions={}),
    )
    api.start_analysis("/uploads/scan.pdf", "math")
    assert api.analysis()["paper_id"] == expected


# -- practice ----------------------------------------------------------------


def test_practice_topics_reads_the_stored_syllabus(api: Api, monkeypatch) -> None:
    from modules.marking.syllabus_parser import SyllabusInfo, SyllabusTopic

    info = SyllabusInfo(
        subject_id="9709",
        topics={"4.2": SyllabusTopic(topic_id="4.2", name="Kinematics")},
        component_topics={"4": ["4.2"]},
    )
    monkeypatch.setattr("app_web.api.load_syllabus", lambda _s: info)
    assert api.practice_topics("9709", "4") == {
        "success": True, "topics": {"4.2": "Kinematics"},
    }


def test_practice_topics_without_a_syllabus_is_a_result(api: Api, monkeypatch) -> None:
    monkeypatch.setattr("app_web.api.load_syllabus", lambda _s: None)
    monkeypatch.setattr("app_web.api.fetch_syllabus", lambda _s: None)
    result = api.practice_topics("9709", "4")
    assert result["success"] is False
    assert result["error"]


def test_a_practice_request_with_no_topics_is_a_result(api: Api, monkeypatch) -> None:
    from core.settings import GraderConfig

    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr("app_web.api.start", lambda *_: pytest.fail("no job"))
    result = api.start_practice("9709", "4", 2023, "s", 2024, "w", [])
    assert result["success"] is False
    assert "at least 1" in result["error"]
    json.dumps(result)


def test_a_backwards_practice_range_is_a_result(api: Api, monkeypatch) -> None:
    from core.settings import GraderConfig

    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr("app_web.api.start", lambda *_: pytest.fail("no job"))
    result = api.start_practice("9709", "4", 2024, "s", 2023, "w", ["4.1"])
    assert result == {"success": False, "error": "起始考季晚于结束考季"}
    json.dumps(result)


def test_a_practice_job_hands_its_set_to_save_and_a_rebuild_clears_it(
    api: Api, monkeypatch,
) -> None:
    from core.settings import GraderConfig
    from modules.marking.syllabus_parser import SyllabusInfo, SyllabusTopic

    info = SyllabusInfo(
        subject_id="9709",
        topics={"4.2": SyllabusTopic(topic_id="4.2", name="Kinematics")},
        component_topics={"4": ["4.2"]},
    )
    events: list[dict] = []
    saved: list[bytes] = []
    builds: list[int] = []

    manifest = ExportManifest(
        export_id="20261009-153012-practice", kind="practice", title="9709 P4",
        created_at=datetime.datetime(2026, 10, 9, 15, 30, 12),
        questions=[
            ExportedQuestion(paper_id="9709_s23_qp_41", question_id=q, pages=[n])
            for n, q in enumerate(("Q1", "Q2"), 1)
        ],
        papers={},
    )

    def fake_build(_request, _topics, *, on_progress, **_kw):
        builds.append(1)
        on_progress("分类", 1, 1, "9709_s23_qp_41")
        if len(builds) == 2:
            raise ValueError("这个范围里没有考到所选 topic 的题")
        return manifest, b"%PDF", ["w"]

    def inline_start(_name, work):
        work()
        return {"success": True}

    def capture_save(data, suggested, _types):
        saved.append(data)
        assert suggested == "20261009-153012-practice.pdf"
        return {"success": True, "path": "/x.pdf"}

    monkeypatch.setattr(GraderConfig, "try_load", lambda: GraderConfig(api_key="k"))
    monkeypatch.setattr("app_web.api.load_syllabus", lambda _s: info)
    monkeypatch.setattr("app_web.api.build_practice", fake_build)
    monkeypatch.setattr("app_web.api.start", inline_start)
    monkeypatch.setattr("app_web.api.push", events.append)
    monkeypatch.setattr("app_web.api._save_to_chosen_file", capture_save)

    args = ("9709", "4", 2023, "s", 2024, "w", ["4.2"])
    assert api.start_practice(*args) == {"success": True}
    assert events == [
        {"type": "practice_progress", "stage": "分类", "done": 1, "total": 1,
         "paper": "9709_s23_qp_41"},
        {"type": "practice_ready", "count": 2, "warnings": ["w"]},
    ]
    assert api.save_practice() == {"success": True, "path": "/x.pdf"}
    assert saved == [b"%PDF"]
    [record] = api.exports()
    assert (record["export_id"], record["question_count"]) == (
        "20261009-153012-practice", 2,
    )
    assert "papers" not in record
    assert api.save_export_blank("20261009-153012-practice")["success"] is True
    assert saved == [b"%PDF", b"%PDF"]
    saved.clear()

    with pytest.raises(ValueError):
        api.start_practice(*args)
    assert api.save_practice()["success"] is False
    assert saved == []


def test_saving_before_building_is_a_result(api: Api) -> None:
    assert api.save_practice()["success"] is False


def test_a_whole_paper_is_recorded_under_the_id_confirmed_on_the_page(
    api: Api,
) -> None:
    """Overrides are keyed by the paper the question was graded under; the
    rows then go to the id the student typed."""
    _graded_run(api)

    out = api.confirm_results("9701_w25_qp_22", overrides={f"{_PAPER}:1": 2})

    [sitting] = api.sittings()
    assert (sitting["source"], sitting["score_raw"], sitting["partial"]) == (
        "9701_w25_qp_22", 5.0, False,
    )
    assert (out["score"], out["max_score"]) == (5.0, 6.0)
    assert {a.paper_id for a in api._attempts.load_all()} == {"9701_w25_qp_22"}
    assert [m.question_id for m in api._mistakes.load_all()] == ["2"]


def test_a_record_id_that_is_not_one_is_refused(api: Api) -> None:
    """The id comes from the page; it must not reach outside exports/."""
    out = api.save_export_blank("../../data")
    assert out["success"] is False


# -- paper_pdf ---------------------------------------------------------------


@pytest.fixture
def stored_paper(api: Api, tmp_path):
    """A paper with both PDFs on disk, in a store under tmp_path."""
    from core.models import PaperRecord
    from core.storage import CSVStore
    from modules.manager import PaperManager

    qp = tmp_path / "qp.pdf"
    ms = tmp_path / "ms.pdf"
    qp.write_bytes(b"%PDF-qp")
    ms.write_bytes(b"%PDF-ms")
    api._store = CSVStore(csv_path=tmp_path / "data.csv")
    api._manager = PaperManager(api._store)
    record = PaperRecord(
        paper_id="9709_s24_qp_12", qp_path=str(qp), ms_path=str(ms),
    )
    api._store.save_all([record])
    return record


def test_paper_pdf_returns_the_file_as_base64(api: Api, stored_paper) -> None:
    result = api.paper_pdf(stored_paper.paper_id, "ms")

    assert result["success"] is True
    assert base64.b64decode(result["data"]) == b"%PDF-ms"
    assert result["kinds"] == ["qp", "ms"]
    json.dumps(result)


def test_paper_pdf_lists_only_the_files_on_disk(api: Api, stored_paper) -> None:
    Path(stored_paper.ms_path).unlink()

    assert api.paper_pdf(stored_paper.paper_id, "qp")["kinds"] == ["qp"]
    missing = api.paper_pdf(stored_paper.paper_id, "ms")
    assert missing["success"] is False
    assert missing["error"]


@pytest.mark.parametrize(
    ("paper_id", "kind"),
    [("nope", "qp"), ("9709_s24_qp_12", "answers"), ("9709_s24_qp_12", "../../etc")],
)
def test_paper_pdf_refuses_what_it_has_no_file_for(
    api: Api, stored_paper, paper_id: str, kind: str,
) -> None:
    result = api.paper_pdf(paper_id, kind)

    assert result["success"] is False
    assert result["error"]


# -- open_pdf ----------------------------------------------------------------


@pytest.fixture
def launched(monkeypatch) -> list[str]:
    """What was handed to the system, instead of a viewer coming up."""
    paths: list[str] = []
    monkeypatch.setattr("modules.manager._launch", paths.append)
    return paths


@pytest.mark.parametrize("kind", ["qp", "ms"])
def test_open_pdf_hands_the_papers_file_to_the_system(
    api: Api, stored_paper, launched, kind: str,
) -> None:
    assert api.open_pdf(stored_paper.paper_id, kind)["success"] is True
    assert launched == [getattr(stored_paper, f"{kind}_path")]


def test_open_pdf_opens_a_sittings_answer_paper(
    api: Api, tmp_path, launched,
) -> None:
    answers = tmp_path / "answers.pdf"
    answers.write_bytes(b"%PDF-answers")
    _put_sitting(api, answer_path=str(answers))

    assert api.open_pdf("s1", "answer")["success"] is True
    assert launched == [str(answers)]


@pytest.mark.parametrize(
    ("item_id", "kind"),
    [("nope", "qp"), ("9709_s24_qp_12", "../../etc"), ("gone", "answer")],
)
def test_open_pdf_refuses_what_it_has_no_file_for(
    api: Api, stored_paper, launched, item_id: str, kind: str,
) -> None:
    result = api.open_pdf(item_id, kind)

    assert result["success"] is False and result["error"]
    assert launched == []


def test_open_pdf_launches_nothing_but_a_pdf_on_disk(
    api: Api, stored_paper, tmp_path, launched,
) -> None:
    """The system runs what it is handed, so a path that is not a PDF must
    never get there."""
    script = tmp_path / "run.bat"
    script.write_text("echo", encoding="utf-8")
    Path(stored_paper.ms_path).unlink()
    api._store.save_all([
        stored_paper.model_copy(update={"qp_path": str(script)}),
    ])

    assert api.open_pdf(stored_paper.paper_id, "qp")["success"] is False
    assert api.open_pdf(stored_paper.paper_id, "ms")["success"] is False
    assert launched == []


def test_open_pdf_reports_a_system_with_no_viewer(
    api: Api, stored_paper, monkeypatch,
) -> None:
    def fail(_path: str) -> None:
        raise OSError("no association")

    monkeypatch.setattr("modules.manager._launch", fail)

    result = api.open_pdf(stored_paper.paper_id, "qp")

    assert result["success"] is False and result["error"]


# -- download: preview ---------------------------------------------------------


def test_a_closing_panel_does_not_close_the_preview_opened_after_it(
    api: Api, monkeypatch, tmp_path,
) -> None:
    """Each bridge call runs on its own thread, so the old panel's close can
    arrive after the new panel's open."""
    from modules.downloader import DownloadResult
    from modules.question_view import QuestionList

    def preview(request, folder: Path) -> DownloadResult:
        qp = folder / f"{request.paper_id}.pdf"
        qp.write_bytes(b"%PDF")
        return DownloadResult(success=True, paper_id=request.paper_id, qp_path=str(qp))

    monkeypatch.setattr(api._downloader, "preview", preview)
    monkeypatch.setattr(
        "app_web.api.list_questions",
        lambda *_: QuestionList(success=True, questions=["Q1"]),
    )

    api.preview_paper("9702_s23_qp_42", "1")
    api.preview_paper("9702_s23_qp_42", "2")
    api.close_preview("1")
    assert api._preview is not None and api._preview_dir.is_dir()

    folder = api._preview_dir
    api.close_preview("2")
    assert api._preview is None and not folder.exists()


# -- settings ----------------------------------------------------------------


@pytest.fixture
def env_file(tmp_path, monkeypatch) -> Path:
    """Both configs read and write a .env under tmp_path, with no GRADER_ or
    SMTP variable leaking in from the machine running the tests."""
    from core.settings import GraderConfig, MailConfig

    path = tmp_path / ".env"
    monkeypatch.setattr("core.settings._ENV_PATH", path)
    monkeypatch.setitem(GraderConfig.model_config, "env_file", str(path))
    monkeypatch.setitem(MailConfig.model_config, "env_file", str(path))
    for name in ("GRADER_API_KEY", "GRADER_BASE_URL", "GRADER_MODEL",
                 "GRADER_DPI", "GRADER_ENABLE_THINKING", "GRADER_CONCURRENCY",
                 "SENDER_APP_PASSWORD", "SENDER_EMAIL", "GOODNOTES_EMAIL"):
        monkeypatch.delenv(name, raising=False)
    return path


def test_blank_api_key_keeps_the_stored_one(api: Api, env_file: Path) -> None:
    assert api.save_grader_settings("sk-1", "", "m1", 200, False, 4)["success"]
    assert api.save_grader_settings("", "", "m2", 200, False, 4)["success"]
    text = env_file.read_text()
    assert "GRADER_API_KEY=sk-1" in text
    assert "GRADER_MODEL=m2" in text


def test_dpi_and_thinking_round_trip(api: Api, env_file: Path) -> None:
    assert api.save_grader_settings("sk-1", "", "m1", 300, True, 2)["success"]
    out = api.grader_settings()
    assert out["dpi"] == 300
    assert out["enable_thinking"] is True
    assert out["concurrency"] == 2


def test_clear_cache_empties_one_directory(
    api: Api, tmp_path: Path, monkeypatch,
) -> None:
    from core.settings import app_settings

    monkeypatch.setattr(app_settings, "base_dir", tmp_path)
    (tmp_path / ".cache" / "ms").mkdir(parents=True)
    (tmp_path / ".cache" / "ms" / "a.json").write_text("xyz")
    (tmp_path / ".cache" / "gt").mkdir()
    (tmp_path / ".cache" / "gt" / "b.json").write_text("12")
    assert api.cache_sizes() == {"ms": 3, "topics": 0, "gt": 2, "questions": 0}

    assert api.clear_cache("ms") == {"success": True}
    assert api.cache_sizes()["ms"] == 0
    assert (tmp_path / ".cache" / "ms").is_dir()
    assert (tmp_path / ".cache" / "gt" / "b.json").exists()
    assert not api.clear_cache("syllabus")["success"]


def test_clear_cache_waits_for_a_running_job(api: Api, monkeypatch) -> None:
    monkeypatch.setattr("app_web.api.running", lambda: "解析")
    r = api.clear_cache("ms")
    assert r == {"success": False, "error": "解析 还在进行中，请稍候"}


def test_dpi_out_of_range_is_refused(api: Api, env_file: Path) -> None:
    assert not api.save_grader_settings("sk-1", "", "m1", 1000, False, 4)["success"]


def test_blank_api_key_with_nothing_stored_is_refused(api: Api, env_file: Path) -> None:
    r = api.save_grader_settings("", "", "m1", 200, False, 4)
    assert r == {"success": False, "error": "API Key 没填"}
    assert not env_file.exists()


def test_blank_mail_password_keeps_the_stored_one(api: Api, env_file: Path) -> None:
    api._mail = None
    save = api.save_mail_settings
    assert not save("smtp.x", 465, "a@x.com", "", "g@x.com")["success"]
    assert save("smtp.x", 465, "a@x.com", "pw", "g@x.com")["success"]
    assert save("smtp.x", 465, "a@x.com", "", "new@x.com")["success"]
    text = env_file.read_text()
    assert "SENDER_APP_PASSWORD=pw" in text
    assert "GOODNOTES_EMAIL=new@x.com" in text


# -- one sitting -------------------------------------------------------------


def _join_notes() -> None:
    for t in threading.enumerate():
        if t.name == "tutor-notes":
            t.join(timeout=5)


_EXPORT = "20260101-000000-practice"


def _graded_sitting(api: Api) -> str:
    _graded_run(api)
    return api.confirm_results(_PAPER)["sitting_id"]


def _three_tables(api: Api) -> list[object]:
    return [
        api._sittings.load_all(), api._attempts.load_all(), api._mistakes.load_all(),
    ]


def _put_sitting(api: Api, **fields: object) -> None:
    api._sittings.put(Sitting.model_validate({
        "sitting_id": "s1", "kind": "paper", "source": _PAPER, "title": _PAPER,
        "done_at": datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
        "score_raw": 30.0, "score_total": 60.0, **fields,
    }))


def _mistake(question_id: str, comment: str) -> MistakeRecord:
    return MistakeRecord(
        paper_id=_PAPER, question_id=question_id, topic_id="7",
        topic_name="Equilibria", score=1.0, max_score=4.0, comment=comment,
        timestamp=datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
        sitting_id="s1",
    )


def test_a_sitting_lists_its_questions_with_reasons(api: Api, stored_paper) -> None:
    _graded_run(api)
    api._run.results[1] = api._run.results[1].model_copy(update={  # type: ignore[union-attr]
        "marks": [MarkDetail(code="M1", awarded=False, reason="no working")],
        "comment": "show it",
    })
    sid = api.confirm_results(stored_paper.paper_id)["sitting_id"]

    out = api.sitting(sid)

    assert out["success"] is True
    assert out["sitting"]["sitting_id"] == sid
    listed = [(q["question_id"], q["score"], q["editable"]) for q in out["questions"]]
    assert listed == [("1", 0, True), ("2", 1, True), ("3", 2, True)]
    second = out["questions"][1]
    assert second["marks"] == [
        {"code": "M1", "awarded": False, "reason": "no working"},
    ]
    assert (second["comment"], second["error_type"]) == ("show it", "concept")
    pid = stored_paper.paper_id
    assert out["topics"] == {pid: {"7": "Equilibria", "8": "Kinetics"}}
    assert out["papers"] == {pid: ["qp", "ms"]}
    assert out["has_answer"] is False
    json.dumps(out)


def test_a_sitting_that_is_gone_is_told_from_one_that_cannot_be_read(
    api: Api, tmp_path, monkeypatch,
) -> None:
    _put_sitting(api)

    assert api.sitting("nope") == {
        "success": False, "error": "找不到这次作答", "gone": True,
    }

    def locked() -> list[object]:
        raise PermissionError(13, "locked", str(tmp_path / "attempts.csv"))

    # A KeyError out of a table is not a missing sitting either.
    def headless() -> list[object]:
        raise KeyError("score")

    for broken in (locked, headless):
        monkeypatch.setattr(api._attempts, "load_all", broken)
        out = api.sitting("s1")
        assert out["success"] is False
        assert "gone" not in out
        assert out["error"] != "找不到这次作答"


def test_a_migrated_sitting_shows_its_mistakes_read_only(api: Api) -> None:
    _put_sitting(api)
    api._mistakes.save_all([_mistake("Q2", "sign")])
    api.topics_for = lambda _: None  # type: ignore[method-assign]

    out = api.sitting("s1")

    assert out["questions"] == [{
        "paper_id": _PAPER, "question_id": "Q2", "topic_id": "7",
        "topic_name": "Equilibria", "error_type": None, "score": 1.0,
        "max_score": 4.0, "comment": "sign", "marks": [], "editable": False,
    }]
    assert (out["topics"], out["papers"]) == ({_PAPER: None}, {})


def test_a_comment_missing_from_the_attempt_comes_from_the_mistake(api: Api) -> None:
    sid = _graded_sitting(api)
    api._mistakes.save_all([
        m.model_copy(update={"comment": "from the mistake"})
        for m in api._mistakes.load_all()
    ])

    out = api.sitting(sid)

    assert [(q["question_id"], q["comment"]) for q in out["questions"]] == [
        ("1", "from the mistake"), ("2", "from the mistake"), ("3", ""),
    ]


def test_the_answer_paper_is_offered_only_while_it_exists(api: Api, tmp_path) -> None:
    answers = tmp_path / "answers.pdf"
    answers.write_bytes(b"%PDF-answers")
    _put_sitting(api, answer_path=str(answers))
    api.topics_for = lambda _: None  # type: ignore[method-assign]

    assert api.sitting("s1")["has_answer"] is True
    assert base64.b64decode(api.answer_pdf("s1")["data"]) == b"%PDF-answers"

    answers.unlink()

    assert api.sitting("s1")["has_answer"] is False
    assert api.answer_pdf("s1")["success"] is False


def test_a_sitting_is_moved_and_retotalled(api: Api) -> None:
    _put_sitting(api)

    out = api.edit_sitting("s1", {"day": "2026-03-04", "score_raw": 45})

    assert out == {"success": True}
    (sitting,) = api._sittings.load_all()
    assert (sitting.done_at.date(), sitting.score_raw, sitting.score_total) == (
        datetime.date(2026, 3, 4), 45, 60,
    )


def test_a_question_is_regraded_and_untagged(api: Api) -> None:
    sid = _graded_sitting(api)

    out = api.edit_question(
        sid, _PAPER, "1", {"score": 2, "topic_id": None, "error_type": None},
    )

    assert out == {"success": True}
    first = api._attempts.load_all()[0]
    assert (first.score, first.topic_id, first.error_type) == (2, None, None)
    assert [m.question_id for m in api._mistakes.load_all()] == ["2"]
    assert api._sittings.load_all()[0].score_raw == 5


def test_edits_that_cannot_stand_are_results(api: Api) -> None:
    sid = _graded_sitting(api)
    before = _three_tables(api)

    refused = [
        api.edit_question(sid, _PAPER, "1", {"score": 3}),
        api.edit_question(sid, _PAPER, "1", {"score": "1"}),
        api.edit_question(sid, _PAPER, "1", {"error_type": "nonsense"}),
        api.edit_question(sid, _PAPER, "1", {"points": 1}),
        api.edit_question(sid, _PAPER, "9", {"score": 1}),
        api.edit_question(sid, _PAPER, "1", None),  # type: ignore[arg-type]
        api.edit_sitting(sid, {"day": "2026-13-01"}),
        api.edit_sitting(sid, {"day": "2026-02-30"}),
        api.edit_sitting(sid, {"day": 3}),
        api.edit_sitting(sid, {"score_raw": 1}),
        api.edit_sitting(sid, {"title": "x"}),
        api.edit_sitting("gone", {"day": "2026-01-01"}),
        api.edit_question("gone", _PAPER, "1", {"score": 1}),
        api.delete_sitting("gone"),
        api.sitting("gone"),
        api.answer_pdf("gone"),
    ]

    for out in refused:
        assert out["success"] is False and out["error"], out
    assert _three_tables(api) == before


def test_deleting_the_only_graded_sitting_reopens_the_export(
    api: Api, monkeypatch,
) -> None:
    api._exports.write(
        ExportManifest(
            export_id=_EXPORT, kind="practice", title="t",
            created_at=datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
            questions=[ExportedQuestion(paper_id=_PAPER, question_id="Q1", pages=[1])],
            papers={_PAPER: ExportedPaper(topics={"7": "Frozen"})},
        ),
        b"%PDF",
    )
    _put_sitting(api, kind="practice", source=_EXPORT, title="t")
    api._mistakes.save_all([_mistake("Q2", "sign")])
    assert api.sitting("s1")["topics"] == {_PAPER: {"7": "Frozen"}}
    forgotten: list[dict[str, object]] = []
    monkeypatch.setattr(
        "app_web.api.forget_questions",
        lambda records, **kw: forgotten.append({"records": records, **kw}),
    )

    assert api.delete_sitting("s1") == {"success": True}
    _join_notes()

    assert api.export_answers(_EXPORT) == {"success": False, "error": "批改后才有答案"}
    assert forgotten == [{
        "records": [], "subject_id": "9701", "component": "2",
        "questions": [(_PAPER, "Q2")],
    }]
    assert _three_tables(api) == [[], [], []]


def test_a_note_that_cannot_be_forgotten_does_not_fail_the_delete(
    api: Api, monkeypatch,
) -> None:
    sid = _graded_sitting(api)
    monkeypatch.setattr("app_web.api.forget_questions", _locked)

    assert api.delete_sitting(sid) == {"success": True}
    _join_notes()
    assert api.sittings() == []


def test_a_delete_does_not_wait_for_a_note_being_rewritten(
    api: Api, monkeypatch,
) -> None:
    """The pruning waits instead, and goes by the attempts there are by then."""
    sid = _graded_sitting(api)
    later = api._attempts.load_all()[0].model_copy(update={"sitting_id": "later"})
    pruned: list[list[str]] = []
    monkeypatch.setattr(
        "app_web.api.forget_questions",
        lambda records, **_: pruned.append([r.sitting_id for r in records]),
    )

    with _notes_lock:
        assert api.delete_sitting(sid) == {"success": True}
        assert pruned == []
        api._attempts.save_all([later])
    _join_notes()

    assert pruned == [["later"]]


def test_a_rewrite_that_waited_reads_the_attempts_left(
    api: Api, monkeypatch,
) -> None:
    sid = _graded_sitting(api)
    del api._refresh_notes_later  # the fixture's stub
    monkeypatch.setattr(
        "app_web.api.GraderConfig.try_load", lambda: GraderConfig(api_key="k"),
    )
    seen: list[list[object]] = []
    monkeypatch.setattr(
        "app_web.api.refresh_notes",
        lambda config, records, comments, **_: seen.append([*records, *comments]),
    )
    monkeypatch.setattr("app_web.api.forget_questions", lambda *_, **__: None)

    with _notes_lock:
        api._refresh_notes_later([(_PAPER, "1")])
        api.delete_sitting(sid)
    _join_notes()

    assert seen == [[]]


def _damage(path: Path, how: str) -> None:
    if how == "junk":
        path.write_bytes(b"junk")
        return
    data = bytearray(path.read_bytes())
    # The first member's deflate stream follows its 30-byte header and name.
    start = 30 + len("manifest.json")
    data[start:start + 4] = b"\xff" * 4
    path.write_bytes(bytes(data))


@pytest.mark.parametrize("how", ["junk", "deflate"])
def test_a_damaged_export_leaves_its_sitting_usable(
    api: Api, tmp_path, how: str,
) -> None:
    api._exports.write(
        ExportManifest(
            export_id=_EXPORT, kind="practice", title="t",
            created_at=datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
            questions=[], papers={},
        ),
        b"%PDF",
    )
    _damage(tmp_path / "exports" / f"{_EXPORT}.cpd", how)
    sid = _graded_sitting(api)
    api._sittings.put(api._sittings.load_all()[0].model_copy(
        update={"kind": "practice", "source": _EXPORT},
    ))

    out = api.sitting(sid)
    assert out["success"] is True
    assert out["topics"] == {_PAPER: {"7": "Equilibria", "8": "Kinetics"}}
    assert api.edit_question(sid, _PAPER, "1", {"score": 1}) == {"success": True}
    assert api.exports() == []
    assert api.export_answers(_EXPORT)["success"] is False


@pytest.mark.parametrize("locked", ["_attempts", "_mistakes", "_sittings"])
def test_a_delete_cut_short_still_prunes_the_notes(
    api: Api, monkeypatch, locked: str,
) -> None:
    """The retry finds no rows to name, so the first try has to."""
    sid = _graded_sitting(api)
    pruned: list[set[tuple[str, str]]] = []
    monkeypatch.setattr(
        "app_web.api.forget_questions",
        lambda records, **kw: pruned.append(set(kw["questions"])),
    )
    with monkeypatch.context() as patched:
        store = getattr(api, locked)
        write = "delete" if locked == "_sittings" else "save_all"
        patched.setattr(store, write, _locked)
        assert api.delete_sitting(sid)["success"] is False
    _join_notes()

    assert pruned == [{(_PAPER, q) for q in ("1", "2", "3")}]
    assert api.delete_sitting(sid) == {"success": True}
    _join_notes()


def test_a_file_that_cannot_be_looked_at_is_not_there(
    api: Api, stored_paper, monkeypatch,
) -> None:
    _put_sitting(api, source=stored_paper.paper_id, answer_path="answers.pdf")
    api.topics_for = lambda _: None  # type: ignore[method-assign]

    # Read beforehand: the store looks at the paths itself.
    api._store.load_all = lambda: [stored_paper]  # type: ignore[method-assign]
    looked = Path.is_file

    def denied(path: Path) -> bool:
        if path.suffix == ".pdf":
            raise PermissionError(13, "Permission denied")
        return looked(path)

    monkeypatch.setattr(Path, "is_file", denied)
    out = api.sitting("s1")
    answer = api.answer_pdf("s1")
    monkeypatch.undo()

    assert (out["success"], out["papers"], out["has_answer"]) == (True, {}, False)
    assert answer["success"] is False


def test_one_components_note_failing_leaves_the_others_pruned(
    api: Api, monkeypatch,
) -> None:
    pruned: list[str] = []

    def forget(_records: object, *, component: str, **__: object) -> None:
        if component == "2":
            _locked()
        pruned.append(component)

    monkeypatch.setattr("app_web.api.forget_questions", forget)

    api._forget_in_notes([(_PAPER, "1"), ("9701_s25_qp_42", "1")])

    assert pruned == ["4"]


def test_a_day_the_platform_cannot_place_is_a_result(api: Api, monkeypatch) -> None:
    """Windows raises for years before 1970."""
    _put_sitting(api)

    def refuse(*_: object) -> None:
        raise OSError(22, "Invalid argument")

    monkeypatch.setattr("app_web.api.on_day", refuse)
    said = {"success": False, "error": "日期不对：1969-01-01"}

    assert api.edit_sitting("s1", {"day": "1969-01-01"}) == said
    assert api.record_score(_PAPER, 1, 2, "1969-01-01") == said


@pytest.mark.parametrize(
    ("change", "question", "said"),
    [
        ({"score": "1"}, "1", "得分不是数字"),
        ({"score": 1}, "9", f"找不到这道题：{_PAPER} 9"),
    ],
)
def test_a_refused_question_edit_says_why(
    api: Api, change: dict[str, object], question: str, said: str,
) -> None:
    sid = _graded_sitting(api)

    out = api.edit_question(sid, _PAPER, question, change)

    assert out == {"success": False, "error": said}
