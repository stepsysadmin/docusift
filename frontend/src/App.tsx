import React, { useCallback, useEffect, useState } from "react";
import { Upload } from "lucide-react";
import {
  deleteDocument,
  fetchDocument,
  fetchDocuments,
  fetchStats,
  reindexDocument,
  retryAllFailed,
  scanInbox,
  searchDocuments,
  uploadPdfs,
} from "./api";
import { DocumentList } from "./components/DocumentList";
import { Header } from "./components/Header";
import { PdfViewer } from "./components/PdfViewer";
import { SearchResults } from "./components/SearchResults";
import { UploadModal } from "./components/UploadModal";
import type {
  DocumentItem,
  SearchHit,
  SearchResponse,
  StatsResponse,
} from "./types";

export default function App() {
  const [query, setQuery] = useState("");
  const [ocrOnly, setOcrOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");

  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);

  const [searchResults, setSearchResults] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);

  const [selectedDoc, setSelectedDoc] = useState<DocumentItem | null>(null);
  const [selectedPage, setSelectedPage] = useState(1);
  const [selectedMatchedTerms, setSelectedMatchedTerms] = useState<string[]>([]);

  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [scanningInbox, setScanningInbox] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [windowDragging, setWindowDragging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const refreshLibrary = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([
        fetchStats(),
        fetchDocuments({ ocrOnly }),
      ]);
      setStats(s);
      setDocuments(d.documents);
      // Keep selected document metadata fresh (e.g. when OCR finishes)
      setSelectedDoc((prev) => {
        if (!prev) return null;
        const fresh = d.documents.find((item) => item.id === prev.id);
        return fresh ?? prev;
      });
    } catch (err) {
      console.error("Failed refreshing library:", err);
    } finally {
      setLoadingDocs(false);
    }
  }, [ocrOnly]);

  useEffect(() => {
    refreshLibrary();
  }, [refreshLibrary]);

  // Poll automatically while any documents are queued/processing, or slowly for inbox drops
  useEffect(() => {
    const hasPending = (stats?.pending_documents ?? 0) > 0;
    const intervalMs = hasPending ? 2000 : 8000;
    const timer = window.setInterval(() => {
      refreshLibrary();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [stats?.pending_documents, refreshLibrary]);

  // Debounced instant fuzzy search
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchDocuments(trimmed, { ocrOnly, signal: controller.signal })
        .then((res) => {
          setSearchResults(res);
          setSearching(false);
        })
        .catch((err) => {
          if (err?.name !== "AbortError") {
            setSearching(false);
          }
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, ocrOnly, stats?.indexed_documents]);

  const handleSelectHit = async (hit: SearchHit, pageNumber: number) => {
    setSelectedPage(pageNumber);
    setSelectedMatchedTerms(hit.matched_terms);
    const cached = documents.find((d) => d.id === hit.doc_id);
    if (cached) {
      setSelectedDoc(cached);
    } else {
      try {
        const fetched = await fetchDocument(hit.doc_id);
        setSelectedDoc(fetched);
      } catch (err) {
        console.error(err);
      }
    }
  };

  const handleSelectDocument = (doc: DocumentItem) => {
    setSelectedDoc(doc);
    setSelectedPage(1);
    setSelectedMatchedTerms([]);
  };

  const handleDeleteDocument = async (doc: DocumentItem) => {
    if (!window.confirm(`Delete "${doc.title}" permanently?`)) return;
    try {
      await deleteDocument(doc.id);
      if (selectedDoc?.id === doc.id) {
        setSelectedDoc(null);
      }
      showToast(`Deleted "${doc.title}"`);
      refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleReindexDocument = async (doc: DocumentItem) => {
    try {
      await reindexDocument(doc.id, false);
      showToast(`Re-queued "${doc.title}" for indexing`);
      refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Reindex failed");
    }
  };

  const handleRetryAllFailed = async () => {
    setRetryingFailed(true);
    try {
      const res = await retryAllFailed();
      if (res.retried > 0) {
        showToast(
          `Re-queued ${res.retried} failed ${res.retried === 1 ? "document" : "documents"}`
        );
      } else {
        showToast("No failed documents to retry");
      }
      refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetryingFailed(false);
    }
  };

  const handleScanInbox = async () => {
    setScanningInbox(true);
    try {
      const res = await scanInbox();
      if (res.ingested > 0) {
        showToast(`Ingested ${res.ingested} new PDF(s) from inbox`);
      } else if (res.duplicates > 0) {
        showToast(`Inbox scanned (${res.duplicates} duplicate skipped)`);
      } else {
        showToast("Inbox scanned — no new PDFs found");
      }
      refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Inbox scan failed");
    } finally {
      setScanningInbox(false);
    }
  };

  // Global window drag-and-drop for instant PDF upload
  const handleWindowDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setWindowDragging(false);
    const pdfs = Array.from(e.dataTransfer.files).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf")
    );
    if (pdfs.length === 0) return;
    try {
      const res = await uploadPdfs(pdfs);
      const count = res.uploaded.filter((u) => !u.duplicate).length;
      showToast(
        count > 0
          ? `Uploaded ${count} PDF${count === 1 ? "" : "s"} for indexing`
          : "Document already exists in DocuSift"
      );
      refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Upload failed");
    }
  };

  const isSearchingMode = query.trim().length > 0;

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-slate-50"
      onDragOver={(e) => {
        if (!uploadModalOpen && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setWindowDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setWindowDragging(false);
      }}
      onDrop={handleWindowDrop}
    >
      <Header
        query={query}
        onQueryChange={setQuery}
        ocrOnly={ocrOnly}
        onToggleOcrOnly={() => setOcrOnly((v) => !v)}
        stats={stats}
        onOpenUpload={() => setUploadModalOpen(true)}
        onScanInbox={handleScanInbox}
        scanningInbox={scanningInbox}
        onRetryAllFailed={handleRetryAllFailed}
        retryingFailed={retryingFailed}
      />

      {/* Split-pane workspace */}
      <main className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left pane: Search results or library */}
        <aside className="flex w-full md:w-[400px] lg:w-[440px] shrink-0 flex-col border-r border-slate-200 bg-white">
          {isSearchingMode ? (
            <SearchResults
              results={searchResults}
              loading={searching}
              selectedDocId={selectedDoc?.id ?? null}
              selectedPage={selectedPage}
              onSelectHit={handleSelectHit}
            />
          ) : (
            <DocumentList
              documents={documents}
              loading={loadingDocs}
              selectedDocId={selectedDoc?.id ?? null}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              onSelectDocument={handleSelectDocument}
              onDeleteDocument={handleDeleteDocument}
              onReindexDocument={handleReindexDocument}
              onRetryAllFailed={handleRetryAllFailed}
              retryingFailed={retryingFailed}
              failedCount={stats?.failed_documents ?? 0}
              pendingCount={stats?.pending_documents ?? 0}
              onOpenUpload={() => setUploadModalOpen(true)}
            />
          )}
        </aside>

        {/* Right pane: In-browser PDF viewer with highlights */}
        <section className="hidden md:flex flex-1 min-w-0 flex-col">
          <PdfViewer
            document={selectedDoc}
            initialPage={selectedPage}
            externalQuery={query}
            externalMatchedTerms={selectedMatchedTerms}
            onDocumentUpdated={(updated) => {
              setSelectedDoc(updated);
              refreshLibrary();
            }}
            onPageChange={setSelectedPage}
          />
        </section>
      </main>

      {/* Mobile viewer drawer when a document is opened on narrow screens */}
      {selectedDoc && (
        <div className="fixed inset-0 z-40 flex flex-col bg-white md:hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
            <button
              type="button"
              onClick={() => setSelectedDoc(null)}
              className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              ← Back to list
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <PdfViewer
              document={selectedDoc}
              initialPage={selectedPage}
              externalQuery={query}
              externalMatchedTerms={selectedMatchedTerms}
              onDocumentUpdated={(updated) => {
                setSelectedDoc(updated);
                refreshLibrary();
              }}
              onPageChange={setSelectedPage}
            />
          </div>
        </div>
      )}

      {/* Global drag-drop overlay */}
      {windowDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-950/40 backdrop-blur-sm">
          <div className="rounded-2xl border-2 border-dashed border-indigo-400 bg-white px-10 py-8 text-center shadow-2xl">
            <Upload className="mx-auto h-10 w-10 text-indigo-600" />
            <p className="mt-2 text-base font-semibold text-slate-900">
              Drop PDF files to ingest into DocuSift
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Automatic text indexing &amp; DE/EN OCR
            </p>
          </div>
        </div>
      )}

      <UploadModal
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onUploaded={() => {
          showToast("PDF(s) uploaded and queued for indexing");
          refreshLibrary();
        }}
      />

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
