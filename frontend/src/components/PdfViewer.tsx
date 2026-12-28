import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Loader2,
  Maximize2,
  Pencil,
  RotateCw,
  ScanText,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  fetchDocumentMatches,
  fetchDocumentPages,
  getDocumentDownloadUrl,
  getDocumentViewUrl,
  reindexDocument,
  renameDocument,
} from "../api";
import type {
  DocumentItem,
  DocumentPageText,
  MatchedPage,
} from "../types";
import {
  buildHighlightedTextParts,
  highlightTextLayer,
} from "../utils/highlight";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface PdfViewerProps {
  document: DocumentItem | null;
  initialPage: number;
  externalQuery: string;
  externalMatchedTerms: string[];
  onDocumentUpdated: (doc: DocumentItem) => void;
  onPageChange?: (page: number) => void;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({
  document: doc,
  initialPage,
  externalQuery,
  externalMatchedTerms,
  onDocumentUpdated,
  onPageChange,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(initialPage || 1);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [scale, setScale] = useState<number>(1.2);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [containerWidth, setContainerWidth] = useState<number>(800);

  // In-document search & matches
  const [localQuery, setLocalQuery] = useState(externalQuery);
  const [matchedPages, setMatchedPages] = useState<MatchedPage[]>([]);
  const [matchedTerms, setMatchedTerms] = useState<string[]>(externalMatchedTerms);
  const [pageHighlightCount, setPageHighlightCount] = useState(0);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // View mode: PDF canvas vs Extracted Text
  const [viewMode, setViewMode] = useState<"pdf" | "text">("pdf");
  const [extractedPages, setExtractedPages] = useState<DocumentPageText[]>([]);
  const [loadingText, setLoadingText] = useState(false);

  // Inline title rename
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  // Sync external search query & target page when switching hits
  useEffect(() => {
    setLocalQuery(externalQuery);
    setMatchedTerms(externalMatchedTerms);
  }, [externalQuery, externalMatchedTerms, doc?.id]);

  useEffect(() => {
    if (initialPage >= 1) {
      setPageNumber(initialPage);
      setActiveMatchIdx(0);
    }
  }, [initialPage, doc?.id]);

  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(doc?.title ?? "");
  }, [doc?.id, doc?.title]);

  // Track container width for Fit Width scaling
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc?.id]);

  // Load PDF document via pdfjs-dist
  useEffect(() => {
    if (!doc) {
      setPdfDoc(null);
      setNumPages(0);
      return;
    }

    let cancelled = false;
    setLoadingPdf(true);
    setPdfError(null);

    const url = getDocumentViewUrl(doc.id, doc.updated_at);
    const loadingTask = pdfjsLib.getDocument({
      url,
      withCredentials: false,
    });

    loadingTask.promise
      .then((loaded) => {
        if (cancelled) {
          loaded.destroy();
          return;
        }
        setPdfDoc(loaded);
        setNumPages(loaded.numPages);
        setPageNumber((prev) =>
          Math.min(Math.max(1, prev), Math.max(1, loaded.numPages))
        );
        setLoadingPdf(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setPdfError(err?.message || "Could not load PDF");
        setPdfDoc(null);
        setLoadingPdf(false);
      });

    return () => {
      cancelled = true;
      loadingTask.destroy();
    };
  }, [doc?.id, doc?.updated_at]);

  // Fetch all matching pages & fuzzy-matched terms within this document
  useEffect(() => {
    if (!doc || !localQuery.trim()) {
      setMatchedPages([]);
      setMatchedTerms([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchDocumentMatches(doc.id, localQuery.trim(), controller.signal)
        .then((res) => {
          setMatchedPages(res.matched_pages);
          setMatchedTerms(res.matched_terms);
        })
        .catch((err) => {
          if (err?.name !== "AbortError") {
            // Keep existing external terms if backend query fails temporarily
          }
        });
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [doc?.id, localQuery]);

  // Load extracted text when switching to text view
  useEffect(() => {
    if (!doc || viewMode !== "text") return;
    let cancelled = false;
    setLoadingText(true);
    fetchDocumentPages(doc.id)
      .then((res) => {
        if (!cancelled) setExtractedPages(res.pages);
      })
      .finally(() => {
        if (!cancelled) setLoadingText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [doc?.id, doc?.updated_at, viewMode]);

  const effectiveTerms = useMemo(() => {
    const pageMatch = matchedPages.find((p) => p.page_number === pageNumber);
    const combined = new Set<string>();
    for (const t of pageMatch?.matched_terms ?? []) combined.add(t);
    for (const t of matchedTerms) combined.add(t);
    return Array.from(combined);
  }, [matchedPages, matchedTerms, pageNumber]);

  // Render active PDF page + text layer + highlights
  useEffect(() => {
    if (!pdfDoc || viewMode !== "pdf") return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;

    const renderPage = async () => {
      const safePage = Math.min(Math.max(1, pageNumber), pdfDoc.numPages);
      const page = await pdfDoc.getPage(safePage);
      if (cancelled) return;

      const unscaledViewport = page.getViewport({ scale: 1 });
      const targetScale = fitWidth
        ? Math.max(0.5, Math.min(2.4, (containerWidth - 48) / unscaledViewport.width))
        : scale;
      const viewport = page.getViewport({ scale: targetScale });

      const canvas = canvasRef.current;
      const textLayerDiv = textLayerRef.current;
      if (!canvas || !textLayerDiv) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      renderTask = page.render({ canvasContext: ctx, viewport });
      try {
        await renderTask.promise;
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "RenderingCancelledException") {
          return;
        }
        throw err;
      }
      if (cancelled) return;

      // Render selectable text layer aligned with canvas
      textLayerDiv.innerHTML = "";
      textLayerDiv.style.width = `${viewport.width}px`;
      textLayerDiv.style.height = `${viewport.height}px`;
      textLayerDiv.style.setProperty("--scale-factor", String(viewport.scale));

      const textContent = await page.getTextContent();
      if (cancelled) return;

      textLayerInstance = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport,
      });
      await textLayerInstance.render();
      if (cancelled) return;

      // Apply fuzzy + phrase highlights directly on the rendered TextLayer
      const count = highlightTextLayer(textLayerDiv, localQuery, effectiveTerms);
      setPageHighlightCount(count);
      setActiveMatchIdx(0);
    };

    renderPage().catch((err) => {
      if (!cancelled) {
        console.error("PDF page render error:", err);
      }
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerInstance?.cancel();
    };
  }, [
    pdfDoc,
    pageNumber,
    scale,
    fitWidth,
    containerWidth,
    localQuery,
    effectiveTerms,
    viewMode,
  ]);

  // Highlight active match & smoothly scroll it into view
  useEffect(() => {
    const container = textLayerRef.current;
    if (!container || pageHighlightCount === 0) return;

    const marks = container.querySelectorAll<HTMLElement>("mark.docusift-pdf-mark");
    let firstActiveEl: HTMLElement | null = null;
    marks.forEach((el) => {
      const idx = Number(el.dataset.matchIdx ?? -1);
      if (idx === activeMatchIdx) {
        el.classList.add("docusift-pdf-mark-active");
        if (!firstActiveEl) firstActiveEl = el;
      } else {
        el.classList.remove("docusift-pdf-mark-active");
      }
    });

    if (firstActiveEl) {
      (firstActiveEl as HTMLElement).scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest",
      });
    }
  }, [activeMatchIdx, pageHighlightCount, pageNumber]);

  const goToPage = useCallback(
    (p: number) => {
      const clamped = Math.min(Math.max(1, p), Math.max(1, numPages || doc?.page_count || 1));
      setPageNumber(clamped);
      setActiveMatchIdx(0);
      onPageChange?.(clamped);
    },
    [numPages, doc?.page_count, onPageChange]
  );

  const stepMatch = (delta: 1 | -1) => {
    if (pageHighlightCount > 1) {
      const next = activeMatchIdx + delta;
      if (next >= 0 && next < pageHighlightCount) {
        setActiveMatchIdx(next);
        return;
      }
    }
    if (matchedPages.length > 0) {
      const pageNums = matchedPages.map((p) => p.page_number);
      const curIdx = pageNums.indexOf(pageNumber);
      if (curIdx === -1) {
        goToPage(delta > 0 ? pageNums[0] : pageNums[pageNums.length - 1]);
      } else {
        const targetIdx = (curIdx + delta + pageNums.length) % pageNums.length;
        goToPage(pageNums[targetIdx]);
      }
    }
  };

  const handleSaveTitle = async () => {
    if (!doc || !titleDraft.trim() || titleDraft.trim() === doc.title) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    try {
      const updated = await renameDocument(doc.id, titleDraft.trim());
      onDocumentUpdated(updated);
      setEditingTitle(false);
    } finally {
      setSavingTitle(false);
    }
  };

  const handleForceOcr = async () => {
    if (!doc) return;
    setReindexing(true);
    try {
      const updated = await reindexDocument(doc.id, true);
      onDocumentUpdated(updated);
    } finally {
      setReindexing(false);
    }
  };

  if (!doc) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-slate-100/70 p-8 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
          <FileText className="h-8 w-8 text-indigo-500" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-slate-800">
          Select a document to inspect
        </h2>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
          Click any PDF or search result on the left to open it here with
          automatic page jumping, fuzzy-match highlighting, and one-click download.
        </p>
      </div>
    );
  }

  const currentPageText =
    extractedPages.find((p) => p.page_number === pageNumber)?.content ?? "";

  return (
    <div className="flex h-full flex-col bg-slate-100">
      {/* Primary toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        {/* Title + rename */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {editingTitle ? (
            <div className="flex items-center gap-1.5 flex-1 max-w-md">
              <input
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSaveTitle();
                  if (e.key === "Escape") setEditingTitle(false);
                }}
                autoFocus
                className="w-full rounded-lg border border-indigo-400 px-2.5 py-1 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                disabled={savingTitle}
                onClick={handleSaveTitle}
                className="rounded-lg bg-indigo-600 p-1.5 text-white hover:bg-indigo-700"
                title="Save title"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditingTitle(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <h2
                className="truncate text-sm font-semibold text-slate-900"
                title={doc.title}
              >
                {doc.title}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setTitleDraft(doc.title);
                  setEditingTitle(true);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
                title="Rename title"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              {doc.ocr_applied && (
                <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                  <ScanText className="h-3 w-3" />
                  OCR
                </span>
              )}
            </div>
          )}
        </div>

        {/* Viewer controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Page navigation */}
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => goToPage(pageNumber - 1)}
              className="rounded p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              title="Previous page"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-medium text-slate-700 tabular-nums">
              {pageNumber} / {numPages || doc.page_count || 1}
            </span>
            <button
              type="button"
              disabled={pageNumber >= (numPages || doc.page_count || 1)}
              onClick={() => goToPage(pageNumber + 1)}
              className="rounded p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              title="Next page"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Zoom controls */}
          {viewMode === "pdf" && (
            <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setFitWidth(false);
                  setScale((s) => Math.max(0.5, +(s - 0.15).toFixed(2)));
                }}
                className="rounded p-1 text-slate-600 hover:bg-white"
                title="Zoom out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFitWidth(true)}
                className={`rounded px-2 py-0.5 font-medium ${
                  fitWidth
                    ? "bg-white text-indigo-700 shadow-sm"
                    : "text-slate-600 hover:bg-white"
                }`}
                title="Fit to width"
              >
                {fitWidth ? "Fit" : `${Math.round(scale * 100)}%`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFitWidth(false);
                  setScale((s) => Math.min(2.5, +(s + 0.15).toFixed(2)));
                }}
                className="rounded p-1 text-slate-600 hover:bg-white"
                title="Zoom in"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* PDF vs Text view toggle */}
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("pdf")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
                viewMode === "pdf"
                  ? "bg-white text-indigo-700 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
              title="PDF View"
            >
              <Maximize2 className="h-3 w-3" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => setViewMode("text")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
                viewMode === "text"
                  ? "bg-white text-indigo-700 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
              title="Extracted / OCR Text"
            >
              <FileCode2 className="h-3 w-3" />
              Text
            </button>
          </div>

          <button
            type="button"
            onClick={handleForceOcr}
            disabled={reindexing || doc.status === "processing"}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            title="Force OCR re-processing (DE + EN)"
          >
            <RotateCw className={`h-3.5 w-3.5 ${reindexing ? "animate-spin" : ""}`} />
            <span className="hidden xl:inline">Re-OCR</span>
          </button>

          <a
            href={getDocumentDownloadUrl(doc.id)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download</span>
          </a>
        </div>
      </div>

      {/* In-document search & match navigation bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs">
        <div className="relative w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={localQuery}
            onChange={(e) => setLocalQuery(e.target.value)}
            placeholder="Find in this document…"
            className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-7 text-xs text-slate-800 placeholder-slate-400 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
          {localQuery && (
            <button
              type="button"
              onClick={() => setLocalQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {localQuery.trim() && (
          <>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={pageHighlightCount === 0 && matchedPages.length === 0}
                onClick={() => stepMatch(-1)}
                className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title="Previous match"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={pageHighlightCount === 0 && matchedPages.length === 0}
                onClick={() => stepMatch(1)}
                className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title="Next match"
              >
                Next
              </button>
              {pageHighlightCount > 0 && (
                <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  {activeMatchIdx + 1} / {pageHighlightCount} on p.{pageNumber}
                </span>
              )}
            </div>

            {matchedPages.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-slate-500">Matched pages:</span>
                {matchedPages.slice(0, 12).map((mp) => (
                  <button
                    key={mp.page_number}
                    type="button"
                    onClick={() => goToPage(mp.page_number)}
                    className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition ${
                      mp.page_number === pageNumber
                        ? "bg-indigo-600 text-white"
                        : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-700"
                    }`}
                  >
                    p.{mp.page_number}
                  </button>
                ))}
                {matchedPages.length > 12 && (
                  <span className="text-slate-400">
                    +{matchedPages.length - 12}
                  </span>
                )}
              </div>
            )}

            {matchedPages.length === 0 && pageHighlightCount === 0 && (
              <span className="text-slate-400">No text matches in this PDF</span>
            )}
          </>
        )}
      </div>

      {/* Main viewport */}
      <div
        ref={scrollContainerRef}
        className="relative flex-1 overflow-auto p-6"
      >
        {viewMode === "pdf" ? (
          <div className="flex min-h-full flex-col items-center">
            {loadingPdf && (
              <div className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-xs font-medium text-slate-600 shadow-sm">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                Loading PDF…
              </div>
            )}

            {pdfError && (
              <div className="rounded-xl bg-red-50 px-4 py-3 text-xs text-red-700 ring-1 ring-red-200">
                {pdfError}
              </div>
            )}

            {!loadingPdf && !pdfError && pdfDoc && (
              <div className="relative inline-block overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-300/80">
                <canvas ref={canvasRef} className="block" />
                <div
                  ref={textLayerRef}
                  className="textLayer docusift-text-layer"
                />
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-3xl rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
            <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2 text-xs text-slate-500">
              <span>Extracted text — Page {pageNumber}</span>
              <span>{currentPageText.length.toLocaleString()} chars</span>
            </div>
            {loadingText ? (
              <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                Loading extracted text…
              </div>
            ) : currentPageText.trim() ? (
              <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-800">
                {buildHighlightedTextParts(
                  currentPageText,
                  localQuery,
                  effectiveTerms
                ).map((part, idx) =>
                  part.highlighted ? (
                    <mark
                      key={idx}
                      className="rounded bg-amber-200 px-0.5 font-medium text-slate-900"
                    >
                      {part.text}
                    </mark>
                  ) : (
                    <React.Fragment key={idx}>{part.text}</React.Fragment>
                  )
                )}
              </pre>
            ) : (
              <p className="py-6 text-center text-xs text-slate-400">
                No extracted text on page {pageNumber}. Try clicking{" "}
                <strong>Re-OCR</strong> above if this is a scanned page.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
