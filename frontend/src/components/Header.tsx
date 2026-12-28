import React, { useEffect, useRef } from "react";
import {
  AlertTriangle,
  FileSearch,
  FolderSync,
  Loader2,
  RefreshCw,
  ScanText,
  Search,
  Upload,
  X,
} from "lucide-react";
import type { StatsResponse } from "../types";

interface HeaderProps {
  query: string;
  onQueryChange: (q: string) => void;
  ocrOnly: boolean;
  onToggleOcrOnly: () => void;
  stats: StatsResponse | null;
  onOpenUpload: () => void;
  onScanInbox: () => void;
  scanningInbox: boolean;
  onRetryAllFailed: () => void;
  retryingFailed: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  query,
  onQueryChange,
  ocrOnly,
  onToggleOcrOnly,
  stats,
  onOpenUpload,
  onScanInbox,
  scanningInbox,
  onRetryAllFailed,
  retryingFailed,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.key === "k" && (e.metaKey || e.ctrlKey)) ||
        (e.key === "/" &&
          document.activeElement?.tagName !== "INPUT" &&
          document.activeElement?.tagName !== "TEXTAREA")
      ) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
        {/* Brand */}
        <button
          type="button"
          onClick={() => onQueryChange("")}
          className="flex items-center gap-2.5 text-left group shrink-0"
          title="Return to all documents"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm group-hover:bg-indigo-700 transition-colors">
            <FileSearch className="h-5 w-5" />
          </div>
          <div>
            <div className="text-base font-bold tracking-tight text-slate-900 leading-tight">
              DocuSift
            </div>
            <div className="text-[11px] text-slate-500 leading-tight">
              {stats
                ? `${stats.indexed_documents} indexed · ${stats.total_pages} pages`
                : "Rapid PDF Search"}
            </div>
          </div>
        </button>

        {/* Global fuzzy search input */}
        <div className="relative flex-1 min-w-[240px] max-w-2xl">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Fuzzy search across all PDFs, titles & OCR text... (press /)"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-10 pr-28 text-sm text-slate-900 placeholder-slate-400 shadow-inner transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
          <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
            {query && (
              <button
                type="button"
                onClick={() => onQueryChange("")}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                title="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onToggleOcrOnly}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                ocrOnly
                  ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                  : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-800"
              }`}
              title="Filter to OCR-processed documents only"
            >
              <ScanText className="h-3.5 w-3.5" />
              OCR
            </button>
          </div>
        </div>

        {/* Right actions */}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          {stats && stats.pending_documents > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                Indexing {stats.pending_documents}{" "}
                {stats.pending_documents === 1 ? "file" : "files"}
              </span>
            </div>
          )}

          {stats && stats.failed_documents > 0 && (
            <button
              type="button"
              onClick={onRetryAllFailed}
              disabled={retryingFailed}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100 disabled:opacity-60"
              title="Re-queue all failed documents for indexing"
            >
              {retryingFailed ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5" />
              )}
              <span>Retry {stats.failed_documents} Failed</span>
              {!retryingFailed && <RefreshCw className="h-3 w-3" />}
            </button>
          )}

          <button
            type="button"
            onClick={onScanInbox}
            disabled={scanningInbox}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60"
            title={`Scan watched inbox folder (${stats?.inbox_mode ?? "consume"} mode)`}
          >
            <FolderSync
              className={`h-4 w-4 text-slate-500 ${scanningInbox ? "animate-spin" : ""}`}
            />
            <span className="hidden sm:inline">Scan Inbox</span>
          </button>

          <button
            type="button"
            onClick={onOpenUpload}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[0.99]"
          >
            <Upload className="h-4 w-4" />
            <span>Upload PDFs</span>
          </button>
        </div>
      </div>
    </header>
  );
};
