from __future__ import annotations

import hashlib
import logging
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from .config import settings
from .db import DocumentDB
from .processor import derive_title, process_pdf
from .search import SearchEngine

logger = logging.getLogger("docusift.worker")


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


class IngestionManager:
    def __init__(self, db: DocumentDB, search: SearchEngine) -> None:
        self.db = db
        self.search = search
        self._executor = ThreadPoolExecutor(
            max_workers=max(1, settings.ocr_workers),
            thread_name_prefix="docusift-ingest",
        )
        self._stop_event = threading.Event()
        self._watcher_thread: threading.Thread | None = None
        self._active_lock = threading.Lock()
        self._in_flight: set[str] = set()
        # Track (size, mtime) of candidate files in inbox to ensure copies are complete
        self._seen_candidates: dict[Path, tuple[int, float, float]] = {}

        settings.pdfs_dir.mkdir(parents=True, exist_ok=True)
        settings.inbox_dir.mkdir(parents=True, exist_ok=True)

    def start(self) -> None:
        # Resume any documents left queued/processing from a prior container restart
        for doc_id in self.db.list_pending_ids():
            self.enqueue(doc_id)

        self._watcher_thread = threading.Thread(
            target=self._watch_inbox_loop,
            name="docusift-inbox-watcher",
            daemon=True,
        )
        self._watcher_thread.start()
        logger.info(
            "Inbox watcher started on %s (mode=%s, interval=%.1fs)",
            settings.inbox_dir,
            settings.inbox_mode,
            settings.inbox_poll_interval_sec,
        )

    def stop(self) -> None:
        self._stop_event.set()
        if self._watcher_thread and self._watcher_thread.is_alive():
            self._watcher_thread.join(timeout=3.0)
        self._executor.shutdown(wait=False, cancel_futures=False)

    def ingest_file(
        self,
        *,
        temp_path: Path,
        filename: str,
        source: str,
        source_path: str | None = None,
        move_source: bool = True,
    ) -> tuple[dict[str, Any], bool]:
        """Store a PDF and enqueue it for processing. Returns (document, is_duplicate)."""
        sha256 = compute_sha256(temp_path)
        existing = self.db.find_by_sha256(sha256)
        if existing and existing["status"] != "failed":
            if move_source and temp_path.exists():
                temp_path.unlink(missing_ok=True)
            return existing, True

        doc_id = uuid.uuid4().hex
        stored_path = settings.pdfs_dir / f"{doc_id}.pdf"
        if move_source:
            shutil.move(str(temp_path), str(stored_path))
        else:
            shutil.copy2(str(temp_path), str(stored_path))

        file_size = stored_path.stat().st_size
        initial_title = derive_title(None, filename)
        doc = self.db.create_document(
            doc_id=doc_id,
            sha256=sha256,
            title=initial_title,
            filename=filename,
            stored_path=str(stored_path),
            source=source,
            source_path=source_path,
            file_size=file_size,
        )
        self.enqueue(doc_id)
        return doc, False

    def enqueue(
        self,
        doc_id: str,
        *,
        force_ocr: bool = False,
        clear_existing: bool = False,
    ) -> None:
        with self._active_lock:
            if doc_id in self._in_flight:
                return
            self._in_flight.add(doc_id)
        self._executor.submit(self._process_job, doc_id, force_ocr, clear_existing)

    def retry_all_failed(self) -> list[str]:
        failed_ids = self.db.reset_failed_documents()
        for doc_id in failed_ids:
            self.enqueue(doc_id, force_ocr=False, clear_existing=False)
        logger.info("Re-queued %d failed documents for retry", len(failed_ids))
        return failed_ids

    def _process_job(
        self,
        doc_id: str,
        force_ocr: bool,
        clear_existing: bool,
    ) -> None:
        try:
            doc = self.db.get_document(doc_id)
            if not doc:
                return
            self.db.update_document(doc_id, status="processing", error_message=None)

            pdf_path = Path(doc["stored_path"])
            if not pdf_path.exists():
                raise FileNotFoundError(f"Stored PDF missing: {pdf_path}")

            result = process_pdf(pdf_path, doc["filename"], force_ocr=force_ocr)
            # Preserve custom user title if document was already renamed manually;
            # on first pass use extracted PDF metadata title
            final_title = result.title if doc["page_count"] == 0 else doc["title"]
            ocr_applied = bool(doc["ocr_applied"] or result.ocr_applied)
            ocr_pages = max(int(doc["ocr_pages"] or 0), result.ocr_pages)

            self.db.save_pages(doc_id, result.pages)
            self.db.update_document(
                doc_id,
                title=final_title,
                page_count=result.page_count,
                ocr_applied=ocr_applied,
                ocr_pages=ocr_pages,
                file_size=result.file_size,
            )
            self.search.index_document_pages(
                doc_id=doc_id,
                title=final_title,
                filename=doc["filename"],
                page_count=result.page_count,
                ocr_applied=ocr_applied,
                uploaded_at=doc["created_at"],
                pages=result.pages,
                clear_existing=clear_existing,
            )
            self.db.update_document(
                doc_id,
                status="indexed",
                error_message=None,
            )
            logger.info(
                "Indexed %s (%s): %d pages, ocr=%s",
                doc_id[:8],
                doc["filename"],
                result.page_count,
                ocr_applied,
            )
        except Exception as exc:  # noqa: BLE001
            logger.exception("Failed processing document %s", doc_id)
            self.db.update_document(
                doc_id,
                status="failed",
                error_message=str(exc)[:500],
            )
        finally:
            with self._active_lock:
                self._in_flight.discard(doc_id)

    def scan_inbox_once(self, *, skip_settle: bool = False) -> dict[str, Any]:
        """Scan inbox folder for PDF files and ingest ready ones."""
        ingested = 0
        duplicates = 0
        failed = 0
        pending_settle = 0

        inbox = settings.inbox_dir
        if not inbox.exists():
            return {
                "ingested": 0,
                "duplicates": 0,
                "failed": 0,
                "pending_settle": 0,
            }

        now = time.monotonic()
        discovered: set[Path] = set()

        for path in sorted(inbox.rglob("*")):
            # Skip hidden files and the failed subfolder
            rel_parts = path.relative_to(inbox).parts
            if any(part.startswith(".") or part == "failed" for part in rel_parts):
                continue
            if not path.is_file() or path.suffix.lower() != ".pdf":
                continue

            discovered.add(path)
            try:
                stat = path.stat()
            except OSError:
                continue

            if stat.st_size == 0:
                continue

            if not skip_settle:
                prev = self._seen_candidates.get(path)
                if prev is None or prev[0] != stat.st_size or prev[1] != stat.st_mtime:
                    self._seen_candidates[path] = (stat.st_size, stat.st_mtime, now)
                    pending_settle += 1
                    continue
                if now - prev[2] < settings.inbox_settle_sec:
                    pending_settle += 1
                    continue

            try:
                consume = settings.inbox_mode.lower() != "watch"
                _, is_dup = self.ingest_file(
                    temp_path=path,
                    filename=path.name,
                    source="inbox",
                    source_path=str(path.relative_to(inbox)),
                    move_source=consume,
                )
                self._seen_candidates.pop(path, None)
                if is_dup:
                    duplicates += 1
                else:
                    ingested += 1
            except Exception as exc:  # noqa: BLE001
                logger.warning("Could not ingest inbox file %s: %s", path, exc)
                failed += 1
                self._seen_candidates.pop(path, None)
                if settings.inbox_mode.lower() != "watch" and path.exists():
                    failed_dir = inbox / "failed"
                    failed_dir.mkdir(exist_ok=True)
                    shutil.move(str(path), str(failed_dir / path.name))

        # Prune vanished entries
        for tracked in list(self._seen_candidates.keys()):
            if tracked not in discovered:
                self._seen_candidates.pop(tracked, None)

        return {
            "ingested": ingested,
            "duplicates": duplicates,
            "failed": failed,
            "pending_settle": pending_settle,
        }

    def _watch_inbox_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.scan_inbox_once(skip_settle=False)
            except Exception:  # noqa: BLE001
                logger.exception("Error scanning inbox directory")
            self._stop_event.wait(settings.inbox_poll_interval_sec)
