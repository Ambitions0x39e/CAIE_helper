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
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app_web.api import Api, _invalid
from core.models import ExportedQuestion, ExportManifest, MistakeRecord
from core.storage import AttemptStore, ExportStore, MistakeStore
from modules.marking.grader import QuestionResult
from modules.marking.sheet import Sheet


@pytest.fixture
def api(tmp_path) -> Api:
    """Stores under tmp_path and no note rewrite: a test that confirms a run
    must not append to the real ~/.cie_helper files, nor — on a machine whose
    .env holds grader credentials — call the model from a background thread."""
    a = Api()
    a._mistakes = MistakeStore(tmp_path / "mistakes.csv")
    a._attempts = AttemptStore(tmp_path / "attempts.csv")
    a._exports = ExportStore(tmp_path / "exports")
    a._refresh_notes_later = lambda *_: None  # type: ignore[method-assign]
    return a


def test_grading_type_reads_the_mark_scheme_file_name(api: Api) -> None:
    assert api.grading_type("/papers/9702_s25_ms_21.pdf") == "physics"
    assert api.grading_type("/papers/9702_s25_ms_11.pdf") == "mcq"
    assert api.grading_type("/uploads/scan.pdf") is None


def test_ping_round_trips(api: Api) -> None:
    assert api.ping() == "pong"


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
    api._sheet = Sheet(kind="paper", pdf_path="answers.pdf", items=[])
    api._results = [
        QuestionResult(question="1", marks=[], total=0, max=2, topic="7",
                       error_type="slip", paper_id=_PAPER),
        QuestionResult(question="2", marks=[], total=1, max=2, topic="7",
                       error_type="concept", paper_id=_PAPER),
        QuestionResult(question="3", marks=[], total=2, max=2, topic="7",
                       paper_id=_PAPER),
    ]
    api.submit_score = lambda *_: {"success": True}  # type: ignore[method-assign]
    api.topics_for = lambda _: {"7": "Equilibria", "8": "Kinetics"}  # type: ignore[method-assign]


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


def test_retagging_a_mistake_retags_its_attempts(api: Api) -> None:
    _graded_run(api)
    api.confirm_results("9701_s25_qp_22")

    api.retag_mistake("9701_s25_qp_22", "2", "8")

    assert [(a.question_id, a.topic_name) for a in api._attempts.load_all()] == [
        ("1", "Equilibria"),
        ("2", "Kinetics"),
        ("3", "Equilibria"),
    ]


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
    submitted: list[tuple[str, float, float]] = []
    api.submit_score = lambda pid, score, total: (  # type: ignore[method-assign]
        submitted.append((pid, score, total)) or {"success": True}
    )

    out = api.confirm_results("9701_w25_qp_22", overrides={f"{_PAPER}:1": 2})

    assert submitted == [("9701_w25_qp_22", 5.0, 6.0)]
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
        paper_id="9709_s24_qp_12", status="Pending", qp_path=str(qp), ms_path=str(ms),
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
