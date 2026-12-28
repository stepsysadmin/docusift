from __future__ import annotations

import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

_db_lock = threading.Lock()


class DocumentDB:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        with _db_lock:
            conn = sqlite3.connect(self.db_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    def _init_schema(self) -> None:
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS documents (
                    id TEXT PRIMARY KEY,
                    sha256 TEXT NOT NULL,
                    title TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    stored_path TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'upload',
                    source_path TEXT,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    page_count INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'queued',
                    ocr_applied INTEGER NOT NULL DEFAULT 0,
                    ocr_pages INTEGER NOT NULL DEFAULT 0,
                    error_message TEXT,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at DESC)"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS document_pages (
                    doc_id TEXT NOT NULL,
                    page_number INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    PRIMARY KEY (doc_id, page_number),
                    FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
                )
                """
            )

    @staticmethod
    def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        d = dict(row)
        d["ocr_applied"] = bool(d.get("ocr_applied", 0))
        return d

    def create_document(
        self,
        *,
        doc_id: str,
        sha256: str,
        title: str,
        filename: str,
        stored_path: str,
        source: str,
        file_size: int,
        source_path: str | None = None,
    ) -> dict[str, Any]:
        now = time.time()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO documents (
                    id, sha256, title, filename, stored_path, source, source_path,
                    file_size, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
                """,
                (
                    doc_id,
                    sha256,
                    title,
                    filename,
                    stored_path,
                    source,
                    source_path,
                    file_size,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM documents WHERE id = ?", (doc_id,)
            ).fetchone()
            return self._row_to_dict(row)  # type: ignore[return-value]

    def get_document(self, doc_id: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM documents WHERE id = ?", (doc_id,)
            ).fetchone()
            return self._row_to_dict(row)

    def get_documents_by_ids(self, doc_ids: list[str]) -> dict[str, dict[str, Any]]:
        if not doc_ids:
            return {}
        placeholders = ",".join("?" for _ in doc_ids)
        with self._conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM documents WHERE id IN ({placeholders})", doc_ids
            ).fetchall()
            return {row["id"]: self._row_to_dict(row) for row in rows}  # type: ignore[misc]

    def find_by_sha256(self, sha256: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM documents WHERE sha256 = ? ORDER BY created_at DESC LIMIT 1",
                (sha256,),
            ).fetchone()
            return self._row_to_dict(row)

    def list_documents(
        self,
        *,
        status: str | None = None,
        ocr_only: bool = False,
        limit: int = 2000,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if status:
            clauses.append("status = ?")
            params.append(status)
        if ocr_only:
            clauses.append("ocr_applied = 1")
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM documents {where} ORDER BY created_at DESC LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
            return [self._row_to_dict(r) for r in rows]  # type: ignore[misc]

    def list_pending_ids(self) -> list[str]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT id FROM documents WHERE status IN ('queued', 'processing') ORDER BY created_at ASC"
            ).fetchall()
            return [row["id"] for row in rows]

    def reset_failed_documents(self) -> list[str]:
        now = time.time()
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT id FROM documents WHERE status = 'failed' ORDER BY created_at ASC"
            ).fetchall()
            ids = [row["id"] for row in rows]
            if ids:
                conn.execute(
                    "UPDATE documents SET status = 'queued', error_message = NULL, updated_at = ? WHERE status = 'failed'",
                    (now,),
                )
            return ids

    def update_document(self, doc_id: str, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return self.get_document(doc_id)
        if "ocr_applied" in fields:
            fields["ocr_applied"] = 1 if fields["ocr_applied"] else 0
        fields["updated_at"] = time.time()
        assignments = ", ".join(f"{k} = ?" for k in fields)
        values = list(fields.values()) + [doc_id]
        with self._conn() as conn:
            conn.execute(f"UPDATE documents SET {assignments} WHERE id = ?", values)
            row = conn.execute(
                "SELECT * FROM documents WHERE id = ?", (doc_id,)
            ).fetchone()
            return self._row_to_dict(row)

    def save_pages(self, doc_id: str, pages: list[tuple[int, str]]) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM document_pages WHERE doc_id = ?", (doc_id,))
            conn.executemany(
                "INSERT INTO document_pages (doc_id, page_number, content) VALUES (?, ?, ?)",
                [(doc_id, page_num, text) for page_num, text in pages],
            )

    def get_pages(self, doc_id: str) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT page_number, content FROM document_pages WHERE doc_id = ? ORDER BY page_number ASC",
                (doc_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_document(self, doc_id: str) -> bool:
        with self._conn() as conn:
            conn.execute("DELETE FROM document_pages WHERE doc_id = ?", (doc_id,))
            cur = conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
            return cur.rowcount > 0

    def stats(self) -> dict[str, Any]:
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_documents,
                    SUM(CASE WHEN status = 'indexed' THEN 1 ELSE 0 END) AS indexed_documents,
                    SUM(CASE WHEN status IN ('queued', 'processing') THEN 1 ELSE 0 END) AS pending_documents,
                    SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_documents,
                    SUM(CASE WHEN ocr_applied = 1 THEN 1 ELSE 0 END) AS ocr_documents,
                    COALESCE(SUM(page_count), 0) AS total_pages,
                    COALESCE(SUM(file_size), 0) AS total_bytes
                FROM documents
                """
            ).fetchone()
            return {
                "total_documents": row["total_documents"] or 0,
                "indexed_documents": row["indexed_documents"] or 0,
                "pending_documents": row["pending_documents"] or 0,
                "failed_documents": row["failed_documents"] or 0,
                "ocr_documents": row["ocr_documents"] or 0,
                "total_pages": row["total_pages"] or 0,
                "total_bytes": row["total_bytes"] or 0,
            }
