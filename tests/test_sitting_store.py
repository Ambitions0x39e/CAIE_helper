from __future__ import annotations

import csv
import datetime
import errno
import os
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from pydantic import ValidationError

from core.models import AttemptRecord, MarkDetail, Sitting
from core.settings import app_settings
from core.storage import AttemptStore, MistakeStore, SittingStore

NOW = datetime.datetime(2026, 10, 1, 9, 0, tzinfo=datetime.UTC)


def _sitting(**over) -> Sitting:
    return Sitting(**{
        "sitting_id": "a1", "kind": "paper", "source": "9702_s25_qp_21",
        "title": "9702_s25_qp_21", "score_raw": 45.0, "score_total": 60.0,
        "done_at": NOW, **over,
    })


def test_the_suite_never_reaches_the_real_data():
    assert "cie_tests_" in str(app_settings.base_dir)


def test_a_sitting_round_trips(tmp_path):
    store = SittingStore(tmp_path / "sittings.csv")
    s = _sitting(missing=["9702_s25_qp_21:Q3a"], answer_path="D:/答卷/a.pdf")
    store.put(s)
    assert store.load_all() == [s]
    assert store.get("a1").partial is True
    assert store.get("a1").percentage == 75.0
    assert b"\r\n\r\n" not in (tmp_path / "sittings.csv").read_bytes()


def test_putting_the_same_id_replaces_it(tmp_path):
    store = SittingStore(tmp_path / "sittings.csv")
    store.put(_sitting())
    store.put(_sitting(score_raw=50.0))
    assert [s.score_raw for s in store.load_all()] == [50.0]


def test_delete_removes_one_and_refuses_an_unknown_id(tmp_path):
    store = SittingStore(tmp_path / "sittings.csv")
    store.put(_sitting())
    store.put(_sitting(sitting_id="b2"))
    store.delete("a1")
    assert [s.sitting_id for s in store.load_all()] == ["b2"]
    assert store.get("a1") is None
    with pytest.raises(KeyError):
        store.delete("a1")


@pytest.mark.parametrize("over", [
    {"score_raw": 61.0}, {"score_total": 0.0}, {"score_raw": -1.0},
    {"score_total": float("inf")},
    {"done_at": datetime.datetime(2026, 10, 1)},          # 没有时区
])
def test_an_impossible_sitting_is_refused(over):
    with pytest.raises(ValidationError):
        _sitting(**over)


def test_an_attempt_keeps_its_marking_points(tmp_path):
    store = AttemptStore(tmp_path / "attempts.csv")
    a = AttemptRecord(
        paper_id="p", question_id="Q1", score=1.0, max_score=2.0,
        timestamp=NOW, sitting_id="a1", comment="漏单位",
        marks=[MarkDetail(code="M1", awarded=True, reason="方法对")],
    )
    store.append_many([a])
    assert store.load_all() == [a]


@pytest.mark.parametrize("step", ["rows", "flush", "replace"])
def test_a_failed_write_keeps_the_old_table(tmp_path, monkeypatch, step):
    store = SittingStore(tmp_path / "sittings.csv")
    store.put(_sitting())
    before = (tmp_path / "sittings.csv").read_bytes()

    def fail(*_):
        raise OSError(errno.ENOSPC, "No space left on device")

    if step == "rows":
        def partly(self, rows):
            self.writerow(next(iter(rows)))
            fail()

        monkeypatch.setattr(csv.DictWriter, "writerows", partly)
    else:
        monkeypatch.setattr(os, {"flush": "fsync"}.get(step, step), fail)
    with pytest.raises(OSError):
        store.save_all([_sitting(sitting_id=str(n)) for n in range(50)])

    assert (tmp_path / "sittings.csv").read_bytes() == before
    assert [p.name for p in tmp_path.iterdir()] == ["sittings.csv"]


def test_a_table_read_while_it_is_written_is_whole(tmp_path):
    store = SittingStore(tmp_path / "sittings.csv")
    rows = [_sitting(sitting_id=str(n)) for n in range(40)]
    store.save_all(rows)
    done = threading.Event()

    def read():
        lengths = set()
        while not done.is_set():
            lengths.add(len(store.load_all()))
        return lengths

    with ThreadPoolExecutor(1) as pool:
        lengths = pool.submit(read)
        try:
            for _ in range(50):
                store.save_all(rows)
        finally:
            done.set()
        assert lengths.result() == {40}


@pytest.mark.parametrize(("column", "value", "said"), [
    ("done_at", "", "done_at 不是日期"),
    ("done_at", "1/10/2026", "done_at 不是日期: '1/10/2026'"),
    ("done_at", "2026-10-01T09:00:00", "done_at 没有时区"),
    ("score_raw", "", "score_raw 不是数字"),
    ("score_raw", "abc", "score_raw 不是数字: 'abc'"),
    ("score_raw", "-1", "score_raw 不能小于 0"),
    ("score_total", "0", "score_total 要大于 0"),
    ("kind", "exam", "kind 格式不对"),
    ("missing", "[", "missing 格式不对"),
    ("missing", "5", "missing 格式不对"),
])
def test_a_bad_cell_is_named_by_its_column(tmp_path, column, value, said):
    path = tmp_path / "sittings.csv"
    row = {**SittingStore._record_to_row(_sitting()), column: value}
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(row))
        writer.writeheader()
        writer.writerow(row)
    with pytest.raises(ValueError) as caught:
        SittingStore(path).load_all()
    assert str(caught.value) == f"sittings.csv 有 1 条读不出来：\n第 1 条：{said}"


def test_a_table_in_another_encoding_is_named(tmp_path):
    path = tmp_path / "mistakes.csv"
    path.write_bytes("paper_id,comment\r\np,漏单位\r\n".encode("gbk"))
    with pytest.raises(ValueError, match="mistakes.csv 不是 UTF-8 编码"):
        MistakeStore(path).load_all()


def test_rows_written_before_the_column_existed_still_load(tmp_path):
    """2.6 的表头，没有 sitting_id / comment / marks。"""
    a = tmp_path / "attempts.csv"
    a.write_bytes(
        b"paper_id,question_id,topic_id,topic_name,error_type,model_topic_id,"
        b"model_error_type,score,max_score,timestamp\r\n"
        b"p,Q1,,,,,,1.0,2.0,2026-10-01T09:00:00+00:00\r\n"
    )
    m = tmp_path / "mistakes.csv"
    m.write_bytes(
        b"paper_id,question_id,topic_id,topic_name,score,max_score,comment,"
        b"timestamp\r\n"
        b"p,Q1,,,1.0,2.0,c,2026-10-01T09:00:00+00:00\r\n"
    )
    attempt = AttemptStore(a).load_all()[0]
    assert (attempt.sitting_id, attempt.comment, attempt.marks) == ("", "", [])
    assert MistakeStore(m).load_all()[0].sitting_id == ""
