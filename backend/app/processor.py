from __future__ import annotations

import logging
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import fitz  # PyMuPDF

from .config import settings

logger = logging.getLogger("docusift.processor")


@dataclass
class ProcessedPDF:
    title: str
    page_count: int
    pages: list[tuple[int, str]]
    ocr_applied: bool
    ocr_pages: int
    file_size: int


def derive_title(metadata_title: str | None, filename: str) -> str:
    if metadata_title:
        cleaned = re.sub(r"\s+", " ", metadata_title).strip()
        # Filter out meaningless boilerplate titles produced by some PDF generators
        if cleaned and cleaned.lower() not in {
            "untitled",
            "document",
            "microsoft word",
            "none",
            "pdf",
        }:
            return cleaned[:200]
    stem = Path(filename).stem
    readable = re.sub(r"[_\-]+", " ", stem).strip()
    return readable or filename


def _inspect_pdf(pdf_path: Path) -> tuple[str | None, int, list[tuple[int, str]], int]:
    with fitz.open(pdf_path) as doc:
        meta_title = (doc.metadata or {}).get("title")
        page_count = doc.page_count
        pages: list[tuple[int, str]] = []
        low_text_pages = 0
        for idx in range(page_count):
            text = doc.load_page(idx).get_text("text") or ""
            stripped = text.strip()
            if len(stripped) < settings.ocr_min_chars_per_page:
                low_text_pages += 1
            pages.append((idx + 1, text))
    return meta_title, page_count, pages, low_text_pages


def _run_ocrmypdf(input_pdf: Path, output_pdf: Path, *, force: bool = False) -> None:
    cmd = [
        "ocrmypdf",
        "--language",
        settings.ocr_languages,
        "--jobs",
        str(settings.ocr_jobs_per_doc),
        "--optimize",
        "0",
        "--output-type",
        "pdf",
        "--quiet",
    ]
    if force:
        cmd.append("--force-ocr")
    else:
        cmd.append("--skip-text")
    cmd.extend([str(input_pdf), str(output_pdf)])

    logger.info("Running OCRmyPDF (%s) on %s", settings.ocr_languages, input_pdf.name)
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=600,
    )
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        raise RuntimeError(f"ocrmypdf exited with code {proc.returncode}: {stderr[:400]}")


def process_pdf(pdf_path: Path, original_filename: str, *, force_ocr: bool = False) -> ProcessedPDF:
    meta_title, page_count, pages, low_text_pages = _inspect_pdf(pdf_path)
    ocr_applied = False
    ocr_pages = 0

    needs_ocr = force_ocr or (low_text_pages > 0)
    if needs_ocr and page_count > 0:
        with tempfile.TemporaryDirectory(prefix="docusift_ocr_") as tmp_dir:
            ocr_out = Path(tmp_dir) / "ocr_output.pdf"
            try:
                _run_ocrmypdf(pdf_path, ocr_out, force=force_ocr)
                if ocr_out.exists() and ocr_out.stat().st_size > 0:
                    shutil.move(str(ocr_out), str(pdf_path))
                    ocr_applied = True
                    ocr_pages = page_count if force_ocr else low_text_pages
                    # Re-extract text from the newly searchable PDF
                    meta_title_after, page_count, pages, _ = _inspect_pdf(pdf_path)
                    if not meta_title and meta_title_after:
                        meta_title = meta_title_after
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "OCRmyPDF skipped/failed for %s (%s); indexing existing text",
                    original_filename,
                    exc,
                )

    title = derive_title(meta_title, original_filename)
    file_size = pdf_path.stat().st_size if pdf_path.exists() else 0
    return ProcessedPDF(
        title=title,
        page_count=page_count,
        pages=pages,
        ocr_applied=ocr_applied,
        ocr_pages=ocr_pages,
        file_size=file_size,
    )
