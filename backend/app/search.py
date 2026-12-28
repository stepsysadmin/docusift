from __future__ import annotations

import html
import logging
import re
import time
from typing import Any

import meilisearch
from meilisearch.errors import (
    MeilisearchApiError,
    MeilisearchCommunicationError,
    MeilisearchTimeoutError,
)

from .config import settings

logger = logging.getLogger("docusift.search")

HL_PRE = "[[[HL_START]]]"
HL_POST = "[[[HL_END]]]"
_HL_RE = re.compile(r"(\w*)\[\[\[HL_START\]\]\](.*?)\[\[\[HL_END\]\]\](\w*)", re.DOTALL)
_PAGE_BATCH_SIZE = 500


def _extract_marked_terms(text: str) -> list[str]:
    if not text:
        return []
    seen: set[str] = set()
    terms: list[str] = []
    for prefix, inner, suffix in _HL_RE.findall(text):
        cleaned = f"{prefix}{inner}{suffix}".strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            terms.append(cleaned)
    return terms


def _to_safe_highlight_html(text: str) -> str:
    if not text:
        return ""
    escaped = html.escape(text)
    return escaped.replace(HL_PRE, "<mark>").replace(HL_POST, "</mark>")


class SearchEngine:
    def __init__(self) -> None:
        self.client = meilisearch.Client(
            settings.meili_url,
            settings.meili_master_key,
        )
        self.index_name = settings.meili_index_name

    def _wait_task(self, task_uid: int, *, allow_timeout: bool = False) -> None:
        try:
            task = self.client.wait_for_task(
                task_uid,
                timeout_in_ms=settings.meili_task_timeout_ms,
                interval_in_ms=settings.meili_task_poll_interval_ms,
            )
        except MeilisearchTimeoutError:
            if allow_timeout:
                logger.warning(
                    "Meilisearch task %d still queued after %dms; continuing asynchronously",
                    task_uid,
                    settings.meili_task_timeout_ms,
                )
                return
            raise

        status = getattr(task, "status", None)
        if status is None and isinstance(task, dict):
            status = task.get("status")
        if status == "failed":
            err = getattr(task, "error", None)
            if err is None and isinstance(task, dict):
                err = task.get("error")
            raise RuntimeError(f"Meilisearch task {task_uid} failed: {err}")

    def _call_with_retry(self, fn: Any, *args: Any, **kwargs: Any) -> Any:
        delays = (1.0, 2.0, 4.0)
        for attempt, delay in enumerate(delays, start=1):
            try:
                return fn(*args, **kwargs)
            except MeilisearchCommunicationError as exc:
                if attempt == len(delays):
                    raise
                logger.warning(
                    "Meilisearch communication error (attempt %d/%d): %s; retrying in %.1fs",
                    attempt,
                    len(delays),
                    exc,
                    delay,
                )
                time.sleep(delay)

    def wait_and_configure(self, retries: int = 30, delay: float = 1.0) -> None:
        last_err: Exception | None = None
        for attempt in range(1, retries + 1):
            try:
                self.client.health()
                break
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                logger.info(
                    "Waiting for Meilisearch (%d/%d): %s", attempt, retries, exc
                )
                time.sleep(delay)
        else:
            raise RuntimeError(
                f"Meilisearch not reachable at {settings.meili_url}: {last_err}"
            )

        try:
            self.client.get_index(self.index_name)
        except MeilisearchApiError:
            task = self.client.create_index(self.index_name, {"primaryKey": "id"})
            self._wait_task(task.task_uid)

        index = self.client.index(self.index_name)
        task = index.update_settings(
            {
                "searchableAttributes": ["title", "filename", "content"],
                "displayedAttributes": [
                    "id",
                    "doc_id",
                    "title",
                    "filename",
                    "page_number",
                    "page_count",
                    "content",
                    "ocr_applied",
                    "uploaded_at",
                ],
                "filterableAttributes": ["doc_id", "ocr_applied", "page_number"],
                "sortableAttributes": ["uploaded_at", "page_number"],
                "typoTolerance": {
                    "enabled": True,
                    "minWordSizeForTypos": {
                        "oneTypo": 4,
                        "twoTypos": 8,
                    },
                },
            }
        )
        self._wait_task(task.task_uid)
        logger.info("Meilisearch index '%s' ready", self.index_name)

    def health(self) -> dict[str, Any]:
        try:
            res = self.client.health()
            return {"ok": res.get("status") == "available", "detail": res}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "detail": str(exc)}

    def index_document_pages(
        self,
        *,
        doc_id: str,
        title: str,
        filename: str,
        page_count: int,
        ocr_applied: bool,
        uploaded_at: float,
        pages: list[tuple[int, str]],
        clear_existing: bool = False,
    ) -> None:
        index = self.client.index(self.index_name)

        # Only issue a filter-delete when explicitly reindexing an existing document;
        # skipping deletes on new ingests preserves Meilisearch auto-batching under bulk load.
        if clear_existing:
            self.delete_document(doc_id)

        records = [
            {
                "id": f"{doc_id}_p{page_num}",
                "doc_id": doc_id,
                "title": title,
                "filename": filename,
                "page_number": page_num,
                "page_count": page_count,
                "content": content,
                "ocr_applied": ocr_applied,
                "uploaded_at": uploaded_at,
            }
            for page_num, content in pages
        ]
        if not records:
            # Ensure even an empty-text PDF is still searchable by title/filename
            records = [
                {
                    "id": f"{doc_id}_p1",
                    "doc_id": doc_id,
                    "title": title,
                    "filename": filename,
                    "page_number": 1,
                    "page_count": max(page_count, 1),
                    "content": "",
                    "ocr_applied": ocr_applied,
                    "uploaded_at": uploaded_at,
                }
            ]

        last_task_uid: int | None = None
        for offset in range(0, len(records), _PAGE_BATCH_SIZE):
            chunk = records[offset : offset + _PAGE_BATCH_SIZE]
            task = self._call_with_retry(
                index.add_documents, chunk, primary_key="id"
            )
            last_task_uid = task.task_uid

        if last_task_uid is not None:
            self._wait_task(last_task_uid, allow_timeout=True)

    def update_document_title(self, doc_id: str, new_title: str, page_count: int) -> None:
        index = self.client.index(self.index_name)
        updates = [
            {"id": f"{doc_id}_p{p}", "title": new_title}
            for p in range(1, max(page_count, 1) + 1)
        ]
        task = self._call_with_retry(
            index.update_documents, updates, primary_key="id"
        )
        self._wait_task(task.task_uid, allow_timeout=True)

    def delete_document(self, doc_id: str) -> None:
        index = self.client.index(self.index_name)
        task = self._call_with_retry(
            index.delete_documents, filter=f'doc_id = "{doc_id}"'
        )
        self._wait_task(task.task_uid, allow_timeout=True)

    def search_documents(
        self,
        query: str,
        *,
        limit: int = 120,
        ocr_only: bool = False,
    ) -> dict[str, Any]:
        index = self.client.index(self.index_name)
        params: dict[str, Any] = {
            "limit": limit,
            "attributesToCrop": ["content"],
            "cropLength": 28,
            "cropMarker": "…",
            "attributesToHighlight": ["title", "filename", "content"],
            "highlightPreTag": HL_PRE,
            "highlightPostTag": HL_POST,
        }
        if ocr_only:
            params["filter"] = "ocr_applied = true"

        raw = index.search(query, params)

        grouped: dict[str, dict[str, Any]] = {}
        doc_order: list[str] = []

        for hit in raw.get("hits", []):
            doc_id = hit["doc_id"]
            formatted = hit.get("_formatted", {})
            raw_title_hl = formatted.get("title", hit.get("title", ""))
            raw_filename_hl = formatted.get("filename", hit.get("filename", ""))
            raw_content_hl = formatted.get("content", "")

            page_terms = _extract_marked_terms(raw_content_hl)
            title_terms = _extract_marked_terms(raw_title_hl) + _extract_marked_terms(
                raw_filename_hl
            )
            has_content_hit = bool(page_terms)

            if doc_id not in grouped:
                doc_order.append(doc_id)
                grouped[doc_id] = {
                    "doc_id": doc_id,
                    "title": hit.get("title", ""),
                    "title_highlighted": _to_safe_highlight_html(raw_title_hl),
                    "filename": hit.get("filename", ""),
                    "filename_highlighted": _to_safe_highlight_html(raw_filename_hl),
                    "page_count": hit.get("page_count", 1),
                    "ocr_applied": bool(hit.get("ocr_applied", False)),
                    "uploaded_at": hit.get("uploaded_at", 0),
                    "matched_pages": [],
                    "matched_terms": [],
                    "_seen_terms": set(),
                    "_seen_pages": set(),
                }

            entry = grouped[doc_id]
            for term in page_terms + title_terms:
                tl = term.lower()
                if tl not in entry["_seen_terms"]:
                    entry["_seen_terms"].add(tl)
                    entry["matched_terms"].append(term)

            page_num = int(hit.get("page_number", 1))
            if page_num not in entry["_seen_pages"]:
                entry["_seen_pages"].add(page_num)
                if has_content_hit or not entry["matched_pages"]:
                    entry["matched_pages"].append(
                        {
                            "page_number": page_num,
                            "snippet_html": _to_safe_highlight_html(raw_content_hl),
                            "matched_terms": page_terms,
                            "has_content_match": has_content_hit,
                        }
                    )

        results: list[dict[str, Any]] = []
        total_matching_pages = 0
        for doc_id in doc_order:
            entry = grouped[doc_id]
            content_pages = [p for p in entry["matched_pages"] if p["has_content_match"]]
            pages_to_keep = content_pages if content_pages else entry["matched_pages"][:1]
            entry["matched_pages"] = pages_to_keep
            total_matching_pages += len(pages_to_keep)
            entry.pop("_seen_terms", None)
            entry.pop("_seen_pages", None)
            results.append(entry)

        return {
            "query": query,
            "processing_time_ms": raw.get("processingTimeMs", 0),
            "estimated_total_page_hits": raw.get("estimatedTotalHits", len(raw.get("hits", []))),
            "total_documents": len(results),
            "total_matching_pages": total_matching_pages,
            "hits": results,
        }

    def search_within_document(self, doc_id: str, query: str) -> dict[str, Any]:
        index = self.client.index(self.index_name)
        raw = index.search(
            query,
            {
                "filter": f'doc_id = "{doc_id}"',
                "limit": 1000,
                "attributesToCrop": ["content"],
                "cropLength": 24,
                "cropMarker": "…",
                "attributesToHighlight": ["title", "content"],
                "highlightPreTag": HL_PRE,
                "highlightPostTag": HL_POST,
            },
        )

        pages: list[dict[str, Any]] = []
        all_terms: list[str] = []
        seen_terms: set[str] = set()

        for hit in raw.get("hits", []):
            formatted = hit.get("_formatted", {})
            raw_content_hl = formatted.get("content", "")
            page_terms = _extract_marked_terms(raw_content_hl)
            if not page_terms:
                continue
            for term in page_terms:
                if term.lower() not in seen_terms:
                    seen_terms.add(term.lower())
                    all_terms.append(term)
            pages.append(
                {
                    "page_number": int(hit.get("page_number", 1)),
                    "snippet_html": _to_safe_highlight_html(raw_content_hl),
                    "matched_terms": page_terms,
                }
            )

        pages.sort(key=lambda p: p["page_number"])
        return {
            "doc_id": doc_id,
            "query": query,
            "processing_time_ms": raw.get("processingTimeMs", 0),
            "matched_pages": pages,
            "matched_terms": all_terms,
        }
