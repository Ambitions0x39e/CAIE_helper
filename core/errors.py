"""One readable line for an exception that reaches the user.

Network and model-API exceptions stringify to a wall of connection-pool
internals (``HTTPSConnectionPool(host=…): Max retries exceeded …``); this maps
the kinds a user can act on to a sentence and passes the rest through.
"""

from __future__ import annotations

import errno
from urllib.parse import urlparse

import requests
from pydantic import ValidationError

_OPENAI_STATUS: dict[int, str] = {
    400: "模型拒绝了这次请求",
    401: "API Key 无效，检查设置里的 Key",
    403: "这个 API Key 没有权限使用该模型",
    404: "模型接口找不到这个模型，检查模型名和 API 地址",
    429: "模型接口限流或额度已用完，稍后再试",
}


#: Pydantic's own checks on a field, which would otherwise read in English.
_SCORE_FIELDS = {"score": "得分", "score_raw": "得分", "score_total": "满分"}
_FIELD_ERRORS = {
    "greater_than": "要大于 0",
    "greater_than_equal": "不能小于 0",
    "finite_number": "不是数字",
    "float_type": "不是数字",
    "timezone_aware": "没有时区",
}


def _where(exc: requests.RequestException) -> str:
    """`` host `` padded for the sentence it sits in, or 服务器 if unknown."""
    host = urlparse(getattr(exc.request, "url", None) or "").hostname
    return f" {host} " if host else "服务器"


def describe(exc: BaseException) -> str:
    """The message to show for *exc*."""
    if isinstance(exc, ValidationError):
        # ctx.error is a custom validator's own message, without Pydantic's
        # "Value error, " prefix.
        first = exc.errors()[0]
        field = _SCORE_FIELDS.get(str(first["loc"][-1])) if first["loc"] else None
        if field and first["type"] in _FIELD_ERRORS:
            return field + _FIELD_ERRORS[first["type"]]
        return str((first.get("ctx") or {}).get("error") or first["msg"])
    if isinstance(exc, requests.Timeout):
        return f"连接{_where(exc)}超时，稍后再试"
    if isinstance(exc, requests.ConnectionError):
        return f"连不上{_where(exc)}".rstrip() + "，检查网络或代理"
    if isinstance(exc, requests.RequestException):
        return f"访问{_where(exc)}失败"
    # openai is imported lazily by the modules that call it; an exception from
    # it means it is loaded already.
    if type(exc).__module__.startswith("openai"):
        import openai

        if isinstance(exc, openai.APITimeoutError):
            return "模型接口响应超时，稍后再试"
        if isinstance(exc, openai.APIConnectionError):
            return "连不上模型接口，检查网络和 API 地址"
        if isinstance(exc, openai.APIStatusError):
            if exc.status_code >= 500:
                return f"模型接口出错（HTTP {exc.status_code}），稍后再试"
            text = _OPENAI_STATUS.get(exc.status_code)
            return text or f"模型接口返回 HTTP {exc.status_code}"
    if isinstance(exc, FileNotFoundError):
        return f"找不到文件 {exc.filename}"
    if isinstance(exc, PermissionError):
        # A rename names both ends; the target is the file the user knows.
        return f"没有权限访问 {exc.filename2 or exc.filename}"
    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
        return "磁盘空间不够"
    if isinstance(exc, OSError) and exc.filename:
        return f"读写不了 {exc.filename2 or exc.filename}：{exc.strerror}"
    return str(exc) or type(exc).__name__


def describe_row(exc: Exception) -> str:
    """What is wrong with a table row, led by the column to blame."""
    if not isinstance(exc, ValidationError):
        return describe(exc)
    first = exc.errors()[0]
    if first["type"] == "value_error":
        said = describe(exc)
    else:
        said = _FIELD_ERRORS.get(first["type"], "格式不对")
    # Only the column: the rest of loc is a position inside its JSON.
    return " ".join([*map(str, first["loc"][:1]), said])
