import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  FolderInput,
  Loader2,
  RefreshCw,
  ScanText,
  Trash2,
  Upload,
} from "lucide-react";
import { formatBytes, getDocumentDownloadUrl } from "../api";
import type { DocumentItem } from "../types";

interface DocumentListProps {
  documents: DocumentItem[];
  loading: boolean;
  selectedDocId: string | null;
  statusFilter: string;
  onStatusFilterChange: (s: string) => void;
  onSelectDocument: (doc: DocumentItem) => void;
  onDeleteDocument: (doc: DocumentItem) => void;
  onReindexDocument: (doc: DocumentItem) => void;
  onRetryAllFailed: () => void;
  retryingFailed: boolean;
  failedCount: number;
  pendingCount: number;
  onOpenUpload: () => void;
}

function StatusBadge({ doc }: { doc: DocumentItem }) {
  if (doc.status === "indexed") {
    return doc.ocr_applied ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
        <ScanText className="h-3 w-3" />
        OCR ({doc.ocr_pages}p)
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3 w-3" />
        Indexed
      </span>
    );
  }
  if (doc.status === "processing") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-700">
        <Loader2 className="h-3 w-3 animate-spin" />
        Processing / OCR
      </span>
    );
  }
  if (doc.status === "queued") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
        <Clock className="h-3 w-3" />
        Queued
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-700"
      title={doc.error_message ?? "Indexing failed"}
    >
      <AlertTriangle className="h-3 w-3" />
      Failed
    </span>
  );
}

export const DocumentList: React.FC<DocumentListProps> = ({
  documents,
  loading,
  selectedDocId,
  statusFilter,
  onStatusFilterChange,
  onSelectDocument,
  onDeleteDocument,
  onReindexDocument,
  onRetryAllFailed,
  retryingFailed,
  failedCount,
  pendingCount,
  onOpenUpload,
}) => {
  const tabs = [
    { id: "all", label: "All" },
    { id: "indexed", label: "Indexed" },
    {
      id: "processing",
      label: pendingCount > 0 ? `In Progress (${pendingCount})` : "In Progress",
    },
    {
      id: "failed",
      label: failedCount > 0 ? `Failed (${failedCount})` : "Failed",
    },
  ];

  const filtered = documents.filter((doc) => {
    if (statusFilter === "all") return true;
    if (statusFilter === "processing") {
      return doc.status === "processing" || doc.status === "queued";
    }
    return doc.status === statusFilter;
  });

  return (
    <div className="flex h-full flex-col">
      {/* Filter tabs */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-3 py-2">
        <div className="flex items-center gap-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onStatusFilterChange(tab.id)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                statusFilter === tab.id
                  ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200"
                  : "text-slate-600 hover:bg-slate-200/60"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-slate-500">
          {filtered.length} {filtered.length === 1 ? "doc" : "docs"}
        </span>
      </div>

      {/* Retry all failed banner */}
      {failedCount > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-red-200 bg-red-50/90 px-3.5 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-red-800">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" />
            <span>
              {failedCount} {failedCount === 1 ? "document" : "documents"} failed
            </span>
          </div>
          <button
            type="button"
            onClick={onRetryAllFailed}
            disabled={retryingFailed}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm transition hover:bg-red-700 disabled:opacity-60"
          >
            {retryingFailed ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            Retry All Failed
          </button>
        </div>
      )}

      {/* Document items */}
      {loading && documents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
          Loading library…
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500">
            <FileText className="h-6 w-6" />
          </div>
          <p className="mt-3 text-sm font-semibold text-slate-800">
            {documents.length === 0
              ? "No PDF documents yet"
              : "No documents in this filter"}
          </p>
          <p className="mt-1 max-w-xs text-xs text-slate-500">
            Upload PDFs directly here or drop them into the mounted{" "}
            <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[11px]">
              ./inbox
            </code>{" "}
            folder.
          </p>
          {documents.length === 0 && (
            <button
              type="button"
              onClick={onOpenUpload}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload PDFs
            </button>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
          {filtered.map((doc) => {
            const isSelected = selectedDocId === doc.id;
            return (
              <div
                key={doc.id}
                onClick={() => onSelectDocument(doc)}
                className={`group cursor-pointer px-3.5 py-3 transition ${
                  isSelected
                    ? "bg-indigo-50/75 ring-1 ring-inset ring-indigo-200"
                    : "bg-white hover:bg-slate-50"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <FileText
                        className={`h-4 w-4 shrink-0 ${
                          isSelected ? "text-indigo-600" : "text-slate-400"
                        }`}
                      />
                      <span className="truncate text-sm font-medium text-slate-900">
                        {doc.title}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                      <StatusBadge doc={doc} />
                      {doc.source === "inbox" && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                          <FolderInput className="h-2.5 w-2.5" />
                          Inbox
                        </span>
                      )}
                      {doc.page_count > 0 && (
                        <span>
                          {doc.page_count}{" "}
                          {doc.page_count === 1 ? "page" : "pages"}
                        </span>
                      )}
                      <span>·</span>
                      <span>{formatBytes(doc.file_size)}</span>
                    </div>

                    {doc.status === "failed" && doc.error_message && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-red-600">
                        {doc.error_message}
                      </p>
                    )}
                  </div>

                  {/* Quick hover actions */}
                  <div
                    className="flex shrink-0 items-center gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {doc.status === "failed" && (
                      <button
                        type="button"
                        onClick={() => onReindexDocument(doc)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-100 hover:text-indigo-700"
                        title="Retry indexing"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <a
                      href={getDocumentDownloadUrl(doc.id)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                      title="Download PDF"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onDeleteDocument(doc)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-100 hover:text-red-600"
                      title="Delete document"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
