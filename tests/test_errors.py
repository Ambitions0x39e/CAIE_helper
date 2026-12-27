from __future__ import annotations

import httpx
import openai
import pytest
import requests

from core.errors import describe
from modules.downloader import DownloadRequest


def test_connection_error_names_the_host() -> None:
    request = requests.Request("GET", "https://cie.fraft.cn/x.pdf").prepare()
    exc = requests.ConnectionError("Max retries exceeded …", request=request)
    assert describe(exc) == "连不上 cie.fraft.cn，检查网络或代理"


def test_timeout_names_the_host() -> None:
    request = requests.Request("GET", "https://cie.fraft.cn/x.pdf").prepare()
    assert (
        describe(requests.ReadTimeout(request=request))
        == "连接 cie.fraft.cn 超时，稍后再试"
    )


@pytest.mark.parametrize(
    ("status", "start"),
    [(401, "API Key 无效"), (429, "模型接口限流"), (503, "模型接口出错")],
)
def test_openai_status(status: int, start: str) -> None:
    request = httpx.Request("POST", "https://api.example.com/v1/chat")
    response = httpx.Response(status, request=request)
    exc = openai.APIStatusError("raw", response=response, body=None)
    assert describe(exc).startswith(start)


def test_validation_error_is_the_validators_message() -> None:
    with pytest.raises(Exception) as caught:
        DownloadRequest(paper_id="nonsense")
    assert describe(caught.value) == (
        "卷号 'nonsense' 格式不对，应该像 9701_s25_qp_11 或 9701_s25_gt"
    )


@pytest.mark.parametrize(
    ("exc", "said"),
    [
        (PermissionError(13, "Permission denied", "a.csv"), "没有权限访问 a.csv"),
        (PermissionError(13, "Access is denied", "a.csv.tmp", 5, "a.csv"),
         "没有权限访问 a.csv"),
        (OSError(22, "Invalid argument", "a.csv"), "读写不了 a.csv：Invalid argument"),
    ],
)
def test_a_file_error_names_the_file(exc: OSError, said: str) -> None:
    assert describe(exc) == said


def test_unknown_exception_passes_through() -> None:
    assert describe(RuntimeError("boom")) == "boom"
