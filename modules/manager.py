from __future__ import annotations

import base64
import os
import subprocess
import sys
from pathlib import Path

from pydantic import BaseModel, field_validator

from core.errors import describe
from core.models import PaperRecord
from core.storage import CSVStore

# ---------------------------------------------------------------------------
# Input schemas
# ---------------------------------------------------------------------------


class DeleteRequest(BaseModel):
    """Validated input for a deletion operation."""

    model_config = {"strict": True}

    paper_id: str
    delete_local_files: bool = False

    @field_validator("paper_id")
    @classmethod
    def paper_id_non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("paper_id cannot be empty")
        return v


# ---------------------------------------------------------------------------
# Result schemas
# ---------------------------------------------------------------------------


class DeleteResult(BaseModel):
    model_config = {"strict": False}

    success: bool
    paper_id: str
    files_deleted: list[str] = []
    error: str | None = None


class OpenResult(BaseModel):
    model_config = {"strict": False}

    success: bool
    error: str | None = None


class PdfResult(BaseModel):
    model_config = {"strict": False}

    success: bool
    data: str = ""
    kinds: list[str] = []
    error: str | None = None


# ---------------------------------------------------------------------------
# System viewer
# ---------------------------------------------------------------------------


def _launch(path: str) -> None:
    if sys.platform == "win32":
        os.startfile(path)
    else:
        subprocess.run(["open", path], check=True, capture_output=True)


def open_pdf(path: str) -> OpenResult:
    """Open a PDF in whatever the system opens PDFs with.

    Only a PDF: the system runs a script or a program it is handed.
    """
    file = Path(path)
    try:
        if file.suffix.lower() != ".pdf" or not file.is_file():
            return OpenResult(success=False, error="找不到文件")
        _launch(path)
    except (OSError, subprocess.CalledProcessError) as exc:
        return OpenResult(success=False, error=f"打开失败：{describe(exc)}")
    return OpenResult(success=True)


# ---------------------------------------------------------------------------
# Manager class
# ---------------------------------------------------------------------------


class PaperManager:
    """Deletes papers from the library and reads their PDFs for the preview."""

    def __init__(self, store: CSVStore | None = None) -> None:
        self._store = store or CSVStore()

    # ------------------------------------------------------------------
    # Deletion
    # ------------------------------------------------------------------

    def delete(self, request: DeleteRequest) -> DeleteResult:
        """
        Remove a record from the store.
        If delete_local_files=True, also removes the QP and MS PDFs from disk.
        """
        try:
            records = self._store.load_all()
        except ValueError as exc:
            return DeleteResult(
                success=False, paper_id=request.paper_id, error=str(exc)
            )

        target: PaperRecord | None = next(
            (r for r in records if r.paper_id == request.paper_id), None
        )
        if target is None:
            return DeleteResult(
                success=False,
                paper_id=request.paper_id,
                error=f"库里没有 {request.paper_id}",
            )

        files_deleted: list[str] = []

        if request.delete_local_files:
            for attr in ("qp_path", "ms_path"):
                raw_path: str = getattr(target, attr)
                path = Path(raw_path)
                if raw_path and path.exists():
                    try:
                        path.unlink()
                        files_deleted.append(str(path))
                    except OSError as exc:
                        return DeleteResult(
                            success=False,
                            paper_id=request.paper_id,
                            error=f"Could not delete file {path}: {exc}",
                        )

        try:
            self._store.delete(request.paper_id)
        except (KeyError, ValueError) as exc:
            return DeleteResult(
                success=False, paper_id=request.paper_id, error=str(exc)
            )

        return DeleteResult(
            success=True,
            paper_id=request.paper_id,
            files_deleted=files_deleted,
        )

    # ------------------------------------------------------------------
    # Read PDF for the in-app preview
    # ------------------------------------------------------------------

    def read_pdf(self, record: PaperRecord, kind: str) -> PdfResult:
        """One of a paper's PDFs, base64 for the bridge, and which it has on disk."""
        paths = {"qp": record.qp_path, "ms": record.ms_path}
        kinds = [k for k, p in paths.items() if p and Path(p).is_file()]
        if kind not in kinds:
            return PdfResult(
                success=False, kinds=kinds, error=f"找不到 {kind.upper()} 文件",
            )
        try:
            data = Path(paths[kind]).read_bytes()
        except OSError as exc:
            return PdfResult(
                success=False, kinds=kinds, error=f"读取失败：{describe(exc)}",
            )
        return PdfResult(
            success=True, data=base64.b64encode(data).decode(), kinds=kinds,
        )
