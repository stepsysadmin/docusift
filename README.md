# DocuSift

**Sift through hundreds or thousands of PDFs in milliseconds.**

DocuSift is a self-hosted, Dockerized PDF search and OCR engine. Drop PDFs into a watched folder or upload them in your browser — DocuSift extracts page-by-page text, automatically OCRs scanned pages (German & English out of the box), indexes everything into Meilisearch for instant typo-tolerant fuzzy search, and lets you open matching pages directly in an in-browser PDF viewer with hits highlighted right on the page.

![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![Meilisearch](https://img.shields.io/badge/Meilisearch-FF5CAA?logo=meilisearch&logoColor=white)
![React](https://img.shields.io/badge/React_18-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker_Compose-2496ED?logo=docker&logoColor=white)

---

## Features

- **Dual Ingestion**
  - **Web Upload:** Drag & drop PDFs anywhere onto the browser window or use the multi-file upload dialog.
  - **Watched Inbox Folder:** Drop PDFs into `./inbox` (mounted to `/data/inbox`) for automatic background consumption, with file-stability checks and SHA-256 deduplication.
- **Selective OCR (German + English)**
  - Powered by [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) (`--skip-text -l deu+eng`) and Tesseract.
  - Digital pages with selectable text are indexed immediately; scanned or mixed-content PDFs are automatically OCR'd and saved with an embedded searchable text layer.
- **Instant Fuzzy Full-Text Search**
  - Powered by [Meilisearch](https://www.meilisearch.com/) indexing PDF titles, filenames, and page-level text.
  - Typo-tolerant search (e.g., `Datenschuz` → `Datenschutz`, `Complince` → `Compliance`) returning grouped document results, exact page numbers, and highlighted snippets in milliseconds.
- **In-Browser Highlighted PDF Viewer & Download**
  - Powered by Mozilla's [PDF.js](https://mozilla.github.io/pdf.js/) (bundled locally — zero external CDN dependencies).
  - Click any search hit to jump straight to the matching page with **fuzzy-matched words and multi-word phrases highlighted directly on the PDF**.
  - Step between matches (`Prev` / `Next`), search inside the open document, zoom/fit-width, inspect extracted/OCR text, rename titles inline, trigger **Re-OCR**, or **Download** the searchable PDF.
- **Uplift-Ready Docker Compose**
  - Two lightweight containers (~100 MiB total RAM idle), RAM-backed `/tmp` (`tmpfs`) for fast OCR scratch I/O, configurable CPU/memory limits, log rotation, and healthchecks.

---

## Architecture

```mermaid
flowchart LR
    U[Browser / React + PDF.js] -->|Upload, Search, View, Download| API[FastAPI App]
    F[./inbox Folder] -->|Auto Poller| W[Background Ingestion Worker]
    API --> W
    W -->|Text Check & Extraction| MUPDF[PyMuPDF]
    W -->|Scanned Pages Only| OCR[OCRmyPDF + Tesseract DE/EN]
    OCR --> STORE[(./storage PDFs + SQLite)]
    MUPDF --> STORE
    W -->|Page-Level Indexing| MEILI[(Meilisearch v1.12)]
    API -->|Fuzzy Search & Highlights| MEILI
    API -->|Stream / Download PDF| STORE
```

---

## Quick Start

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2

### Run with Docker Compose

```bash
git clone <your-repo-url> docusift
cd docusift

# Optional: customize ports, master key, paths, and resource limits
cp .env.example .env

# Build and start Meilisearch + DocuSift
docker compose up -d --build
```

Open **http://localhost:8000** in your browser.

### Ingesting Documents

1. **Web UI:** Click **Upload PDFs** (or drag and drop PDFs directly onto the page).
2. **Watched Folder:** Copy or move `.pdf` files into `./inbox`. DocuSift waits briefly for copies to finish, consumes them into `./storage`, runs selective OCR if needed, and indexes them automatically. You can also click **Scan Inbox** in the header to trigger an immediate scan.
3. **Keyboard Shortcut:** Press `/` or `⌘K` / `Ctrl+K` anywhere in the UI to jump to the search bar.

---

## Performance & Hardware Sizing

DocuSift is very light at rest (**~97 MiB total RAM idle** across both containers) and scales CPU/RAM primarily with **concurrent OCR jobs**.

| Tier | Document Volume | Est. Pages | Host CPU | Host RAM | Disk (SSD/NVMe) | Suggested `.env` Overrides |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Small / Personal** | 100–500 PDFs | 1k–5k | 2–4 vCPU | 2–4 GB | 5–10 GB | `OCR_WORKERS=1`, `OCR_JOBS_PER_DOC=2`, `DOCUSIFT_MEM_LIMIT=1536M`, `MEILI_MEM_LIMIT=512M`, `OCR_TMPFS_SIZE=512M` |
| **Medium (Default)** | 500–5,000 PDFs | 5k–50k | 4–6 vCPU | 4–8 GB | 20–50 GB | Default settings in `.env.example` |
| **Large / Archive** | 5,000–50,000 PDFs | 50k–500k | 8–16 vCPU | 16+ GB | 100–500 GB | `OCR_WORKERS=4`, `OCR_JOBS_PER_DOC=2`, `DOCUSIFT_MEM_LIMIT=6G`, `MEILI_MEM_LIMIT=4G`, `MEILI_MAX_INDEXING_MEMORY=2Gb`, `OCR_TMPFS_SIZE=2G` |

### Key Bottlenecks & Tuning Tips

- **OCR Throughput:** Digital PDFs extract at ~50–200 pages/sec. Scanned pages (`deu+eng`) take roughly **1.5–4 seconds per page per CPU core** at 300 DPI.
- **CPU Concurrency Rule:** Keep `OCR_WORKERS × OCR_JOBS_PER_DOC ≤ DOCUSIFT_CPU_LIMIT` so Tesseract workers don't contend for the same cores.
- **OCR Memory & Scratch Space:** Each active `OCRmyPDF` worker peaks around **300–600 MiB RAM**. Intermediate page images are written to a RAM-backed `/tmp` (`tmpfs`, sized via `OCR_TMPFS_SIZE`) for faster OCR and lower SSD wear — ensure `DOCUSIFT_MEM_LIMIT` covers both `OCR_TMPFS_SIZE` and active workers.
- **Storage:** Keep `meili_data` and `./storage` on **SSD/NVMe** (avoid slow network shares for Meilisearch LMDB and SQLite WAL files).
- **Single Uvicorn Process:** FastAPI intentionally runs as a single process so only one background inbox watcher runs; concurrency for OCR is handled via `OCR_WORKERS` subprocesses.

---

## Configuration

All settings are configurable via `.env` (see [`.env.example`](.env.example)):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DOCUSIFT_BIND_HOST` | `0.0.0.0` | Host interface to bind (`127.0.0.1` when behind a reverse proxy) |
| `DOCUSIFT_PORT` | `8000` | Exposed web UI & API port |
| `MEILI_MASTER_KEY` | `docusift-master-key-change-me` | Shared Meilisearch master key (**change in production**) |
| `DOCUSIFT_INBOX_DIR` | `./inbox` | Host folder watched for incoming PDFs |
| `DOCUSIFT_STORAGE_DIR` | `./storage` | Host folder storing processed PDFs and `docusift.db` |
| `INBOX_MODE` | `consume` | `consume` moves PDFs out of inbox (corrupt files → `inbox/failed`); `watch` keeps originals in place |
| `INBOX_POLL_INTERVAL_SEC` | `3` | Seconds between automatic inbox scans |
| `INBOX_SETTLE_SEC` | `1.5` | Seconds a file's size/mtime must remain stable before ingesting |
| `OCR_LANGUAGES` | `deu+eng` | Tesseract language codes (`+`-separated) |
| `OCR_MIN_CHARS_PER_PAGE` | `25` | Minimum selectable characters on a page before triggering OCR |
| `OCR_WORKERS` | `2` | Parallel PDF ingestion/OCR workers |
| `OCR_JOBS_PER_DOC` | `2` | CPU threads passed to each `ocrmypdf --jobs` run |
| `OCR_TMPFS_SIZE` | `1G` | Size of RAM-backed `/tmp` scratch mount for OCR |
| `DOCUSIFT_CPU_LIMIT` | `4.0` | CPU cap for `docusift-app` container |
| `DOCUSIFT_MEM_LIMIT` | `2G` | Memory cap for `docusift-app` container |
| `MEILI_CPU_LIMIT` | `2.0` | CPU cap for `docusift-meilisearch` container |
| `MEILI_MEM_LIMIT` | `1G` | Memory cap for `docusift-meilisearch` container |
| `MEILI_MAX_INDEXING_MEMORY` | `512Mb` | Meilisearch peak indexing memory limit |
| `MEILI_MAX_INDEXING_THREADS` | `2` | Meilisearch indexing thread cap |
| `MEILI_TASK_TIMEOUT_MS` | `180000` | Max ms to wait per Meilisearch indexing task before letting it finish asynchronously |

### Adding Extra OCR Languages

German (`deu`) and English (`eng`) are pre-installed in [`Dockerfile`](Dockerfile). To add more languages (e.g., French or Polish):

1. Add `tesseract-ocr-fra` / `tesseract-ocr-pol` to the `apt-get install` list in `Dockerfile`.
2. Update `OCR_LANGUAGES=deu+eng+fra` in `.env`.
3. Rebuild with `docker compose up -d --build`.

---

## Backup & Uplifting to Another Server

All persistent state lives in just two places:

- **`./storage`** (`pdfs/` + `docusift.db`) — your searchable PDFs, extracted page text, and metadata.
- **`meili_data`** (Docker volume) — Meilisearch full-text index.

To move DocuSift to a new host:

```bash
# On the new host
cp .env.example .env
# Edit .env with your host paths, MEILI_MASTER_KEY, and sizing preset
# Copy your ./storage directory (and optionally the meili_data volume)
docker compose up -d --build
```

---

## REST API Overview

DocuSift exposes a clean JSON API under `/api` (interactive OpenAPI docs available at `http://localhost:8000/docs`):

| Endpoint | Description |
| :--- | :--- |
| `GET /api/health` | Health status of FastAPI and Meilisearch |
| `GET /api/stats` | Library totals (indexed, pending, OCR'd docs, total pages, bytes) |
| `GET /api/documents` | List documents (supports `?status=` and `?ocr_only=true`) |
| `POST /api/documents/upload` | Upload one or more PDF files (`multipart/form-data`, field `files`) |
| `GET /api/documents/{id}` | Get document metadata |
| `PATCH /api/documents/{id}` | Rename document title (`{"title": "..."}`) and sync Meilisearch |
| `DELETE /api/documents/{id}` | Delete document from disk, SQLite, and Meilisearch |
| `POST /api/documents/{id}/reindex` | Re-run indexing (pass `?force_ocr=true` to force full OCR) |
| `POST /api/documents/retry-failed` | Re-queue all failed documents for indexing |
| `GET /api/documents/{id}/pages` | Return extracted/OCR text per page |
| `GET /api/documents/{id}/file` | Stream PDF inline for viewing |
| `GET /api/documents/{id}/download` | Download PDF as an attachment |
| `GET /api/search?q=...` | Fuzzy full-text search across all documents with highlighted page snippets |
| `GET /api/documents/{id}/matches?q=...` | All matching pages & fuzzy-matched terms within one document |
| `POST /api/inbox/scan` | Trigger an immediate scan of the inbox folder |

---

## Local Development

If you want hot-reload while developing the frontend or backend:

```bash
# 1. Start Meilisearch only
docker compose up -d meilisearch

# 2. Run the FastAPI backend locally (requires ocrmypdf + tesseract installed locally)
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
MEILI_URL=http://localhost:7700 DATA_DIR=../storage INBOX_DIR=../inbox \
  uvicorn app.main:app --reload --port 8000

# 3. In another terminal, start the Vite dev server (proxies /api -> :8000)
cd frontend
npm install
npm run dev
```

---

## Project Structure

```text
docusift/
├── Dockerfile               # Multi-stage build (Node frontend + Python/OCRmyPDF runtime)
├── docker-compose.yml       # Uplift-ready Compose stack (Meilisearch + DocuSift)
├── .env.example             # Configuration template with Small/Medium/Large sizing presets
├── inbox/                   # Watched folder for automatic PDF ingestion
├── storage/                 # Persisted PDFs and SQLite metadata database
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── main.py          # FastAPI routes & SPA static serving
│       ├── config.py        # Pydantic environment settings
│       ├── db.py            # Thread-safe SQLite store (WAL mode)
│       ├── processor.py     # PyMuPDF text inspection & selective OCRmyPDF runner
│       ├── search.py        # Meilisearch indexing, fuzzy search & safe highlight extraction
│       └── worker.py        # Background ingestion pool & inbox folder watcher
└── frontend/
    └── src/
        ├── App.tsx          # Split-pane workspace & global drag-and-drop
        ├── api.ts           # Typed REST API client
        ├── utils/highlight.ts # Cross-span PDF.js TextLayer fuzzy/phrase highlighter
        └── components/
            ├── Header.tsx
            ├── UploadModal.tsx
            ├── DocumentList.tsx
            ├── SearchResults.tsx
            └── PdfViewer.tsx
```

---

## Built With

- [FastAPI](https://fastapi.tiangolo.com/) — Backend API
- [Meilisearch](https://www.meilisearch.com/) — Typo-tolerant full-text search
- [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) & [Tesseract OCR](https://github.com/tesseract-ocr/tesseract) — Selective German/English OCR
- [PyMuPDF](https://pymupdf.readthedocs.io/) — Fast PDF inspection and text extraction
- [React](https://react.dev/), [Tailwind CSS](https://tailwindcss.com/), and [PDF.js](https://mozilla.github.io/pdf.js/) — Web UI and highlighted in-browser PDF viewer
