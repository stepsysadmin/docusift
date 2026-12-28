from __future__ import annotations

import logging
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import settings
from .db import DocumentDB
from .search import SearchEngine
from .worker import IngestionManager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("docusift")

db = DocumentDB(settings.db_path)
search_engine = SearchEngine()
ingestion = IngestionManager(db, search_engine)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    search_engine.wait_and_configure()
    ingestion.start()
    yield
    ingestion.stop()


app = FastAPI(
    title="DocuSift API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class RenameRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)


@app.get("/api/health")
def health() -> dict[str, Any]:
    meili = search_engine.health()
    return {
        "status": "ok" if meili["ok"] else "degraded",
        "meilisearch": meili,
        "ocr_languages": settings.ocr_languages,
        "inbox_mode": settings.inbox_mode,
    }


@app.get("/api/stats")
def get_stats() -> dict[str, Any]:
    s = db.stats()
    s["ocr_languages"] = settings.ocr_languages
    s["inbox_mode"] = settings.inbox_mode
    s["inbox_dir"] = str(settings.inbox_dir)
    return s


@app.get("/api/documents")
def list_documents(
    status: str | None = Query(default=None),
    ocr_only: bool = Query(default=False),
    limit: int = Query(default=2000, ge=1, le=10000),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    docs = db.list_documents(
        status=status,
        ocr_only=ocr_only,
        limit=limit,
        offset=offset,
    )
    return {"documents": docs, "total": len(docs)}


@app.post("/api/documents/retry-failed")
def retry_failed_documents() -> dict[str, Any]:
    retried_ids = ingestion.retry_all_failed()
    return {"retried": len(retried_ids), "ids": retried_ids}


@app.get("/api/documents/{doc_id}")
def get_document(doc_id: str) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


@app.get("/api/documents/{doc_id}/pages")
def get_document_pages(doc_id: str) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return {"doc_id": doc_id, "pages": db.get_pages(doc_id)}


@app.patch("/api/documents/{doc_id}")
def rename_document(doc_id: str, payload: RenameRequest) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    new_title = payload.title.strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Title cannot be empty")
    updated = db.update_document(doc_id, title=new_title)
    if doc["status"] == "indexed":
        search_engine.update_document_title(doc_id, new_title, doc["page_count"])
    return updated  # type: ignore[return-value]


@app.post("/api/documents/{doc_id}/reindex")
def reindex_document(
    doc_id: str,
    force_ocr: bool = Query(default=False),
) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    was_indexed = doc["status"] == "indexed"
    db.update_document(doc_id, status="queued", error_message=None)
    ingestion.enqueue(doc_id, force_ocr=force_ocr, clear_existing=was_indexed)
    return db.get_document(doc_id)  # type: ignore[return-value]


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: str) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    try:
        search_engine.delete_document(doc_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed deleting %s from Meilisearch: %s", doc_id, exc)
    pdf_path = Path(doc["stored_path"])
    pdf_path.unlink(missing_ok=True)
    db.delete_document(doc_id)
    return {"deleted": True, "id": doc_id}


@app.post("/api/documents/upload")
async def upload_documents(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="No files provided")

    uploaded: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []

    for upload in files:
        filename = Path(upload.filename or "document.pdf").name
        if not filename.lower().endswith(".pdf"):
            errors.append({"filename": filename, "error": "Only PDF files are supported"})
            continue

        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                delete=False, suffix=".pdf", dir=settings.pdfs_dir
            ) as tmp:
                tmp_path = Path(tmp.name)
                shutil.copyfileobj(upload.file, tmp)

            # Quick magic-bytes sanity check
            with tmp_path.open("rb") as f:
                header = f.read(1024)
            if b"%PDF-" not in header:
                tmp_path.unlink(missing_ok=True)
                errors.append({"filename": filename, "error": "File is not a valid PDF"})
                continue

            doc, is_dup = ingestion.ingest_file(
                temp_path=tmp_path,
                filename=filename,
                source="upload",
                move_source=True,
            )
            uploaded.append({"document": doc, "duplicate": is_dup})
        except Exception as exc:  # noqa: BLE001
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            errors.append({"filename": filename, "error": str(exc)})
        finally:
            await upload.close()

    return {"uploaded": uploaded, "errors": errors}


@app.post("/api/inbox/scan")
def scan_inbox() -> dict[str, Any]:
    return ingestion.scan_inbox_once(skip_settle=True)


def _content_disposition(disposition: str, filename: str) -> str:
    ascii_fallback = filename.encode("ascii", "ignore").decode("ascii").replace('"', "")
    if not ascii_fallback:
        ascii_fallback = "document.pdf"
    encoded = quote(filename, safe="")
    return f"{disposition}; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


@app.get("/api/documents/{doc_id}/file")
def view_document_file(doc_id: str) -> FileResponse:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    pdf_path = Path(doc["stored_path"])
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF file missing on disk")
    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        headers={
            "Content-Disposition": _content_disposition("inline", doc["filename"]),
            "Cache-Control": "no-cache",
        },
    )


@app.get("/api/documents/{doc_id}/download")
def download_document_file(doc_id: str) -> FileResponse:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    pdf_path = Path(doc["stored_path"])
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF file missing on disk")
    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        headers={
            "Content-Disposition": _content_disposition("attachment", doc["filename"]),
        },
    )


@app.get("/api/search")
def search(
    q: str = Query(default="", max_length=300),
    ocr_only: bool = Query(default=False),
    limit: int = Query(default=150, ge=1, le=500),
) -> dict[str, Any]:
    cleaned = q.strip()
    if not cleaned:
        return {
            "query": "",
            "processing_time_ms": 0,
            "estimated_total_page_hits": 0,
            "total_documents": 0,
            "total_matching_pages": 0,
            "hits": [],
        }

    result = search_engine.search_documents(cleaned, limit=limit, ocr_only=ocr_only)
    doc_ids = [h["doc_id"] for h in result["hits"]]
    docs_map = db.get_documents_by_ids(doc_ids)

    enriched_hits: list[dict[str, Any]] = []
    for hit in result["hits"]:
        meta = docs_map.get(hit["doc_id"])
        if meta:
            hit["file_size"] = meta["file_size"]
            hit["source"] = meta["source"]
            hit["created_at"] = meta["created_at"]
            hit["status"] = meta["status"]
            hit["ocr_pages"] = meta["ocr_pages"]
            enriched_hits.append(hit)

    result["hits"] = enriched_hits
    result["total_documents"] = len(enriched_hits)
    return result


@app.get("/api/documents/{doc_id}/matches")
def document_matches(
    doc_id: str,
    q: str = Query(..., min_length=1, max_length=300),
) -> dict[str, Any]:
    doc = db.get_document(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return search_engine.search_within_document(doc_id, q.strip())


# Mount built React SPA if present (production Docker container)
if settings.static_dir.exists() and (settings.static_dir / "index.html").exists():
    assets_dir = settings.static_dir / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        candidate = (settings.static_dir / full_path).resolve()
        static_root = settings.static_dir.resolve()
        if (
            full_path
            and str(candidate).startswith(str(static_root))
            and candidate.is_file()
        ):
            return FileResponse(candidate)
        return FileResponse(settings.static_dir / "index.html")
