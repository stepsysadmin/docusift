import React from "react";
import {
  Download,
  FileText,
  Loader2,
  ScanText,
  SearchX,
} from "lucide-react";
import { formatBytes, getDocumentDownloadUrl } from "../api";
import type { SearchHit, SearchResponse } from "../types";

interface SearchResultsProps {
  results: SearchResponse | null;
  loading: boolean;
  selectedDocId: string | null;
  selectedPage: number;
  onSelectHit: (hit: SearchHit, pageNumber: number) => void;
}

export const SearchResults: React.FC<SearchResultsProps> = ({
  results,
  loading,
  selectedDocId,
  selectedPage,
  onSelectHit,
}) => {
  if (loading && !results) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-slate-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
        Searching documents…
      </div>
    );
  }

  if (!results) return null;

  return (
    <div className="flex h-full flex-col">
      {/* Summary bar */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-4 py-2 text-xs text-slate-600">
        <div>
          <span className="font-semibold text-slate-900">
            {results.total_documents}
          </span>{" "}
          {results.total_documents === 1 ? "document" : "documents"} ·{" "}
          <span className="font-medium text-slate-800">
            {results.total_matching_pages}
          </span>{" "}
          matching {results.total_matching_pages === 1 ? "page" : "pages"}
        </div>
        <div className="flex items-center gap-2 text-slate-400">
          {loading && <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />}
          <span>{results.processing_time_ms} ms</span>
        </div>
      </div>

      {/* Results list */}
      {results.hits.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <SearchX className="h-10 w-10 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-700">
            No matches for &ldquo;{results.query}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-500 max-w-xs">
            Try fewer words, another spelling, or check if recently uploaded PDFs are still being OCR&apos;d.
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
          {results.hits.map((hit) => {
            const isSelected = selectedDocId === hit.doc_id;
            const firstPage = hit.matched_pages[0]?.page_number ?? 1;

            return (
              <div
                key={hit.doc_id}
                onClick={() => onSelectHit(hit, firstPage)}
                className={`cursor-pointer p-3.5 transition ${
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
                      <h3
                        className="snippet-html truncate text-sm font-semibold text-slate-900"
                        dangerouslySetInnerHTML={{
                          __html: hit.title_highlighted || hit.title,
                        }}
                      />
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span
                        className="snippet-html truncate max-w-[200px]"
                        dangerouslySetInnerHTML={{
                          __html: hit.filename_highlighted || hit.filename,
                        }}
                      />
                      <span>·</span>
                      <span>
                        {hit.page_count}{" "}
                        {hit.page_count === 1 ? "page" : "pages"}
                      </span>
                      {hit.file_size ? (
                        <>
                          <span>·</span>
                          <span>{formatBytes(hit.file_size)}</span>
                        </>
                      ) : null}
                      {hit.ocr_applied && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                          <ScanText className="h-2.5 w-2.5" />
                          OCR
                        </span>
                      )}
                    </div>
                  </div>

                  <a
                    href={getDocumentDownloadUrl(hit.doc_id)}
                    onClick={(e) => e.stopPropagation()}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                    title="Download PDF"
                  >
                    <Download className="h-4 w-4" />
                  </a>
                </div>

                {/* Page match snippets */}
                {hit.matched_pages.length > 0 && (
                  <div className="mt-2.5 space-y-1.5">
                    {hit.matched_pages.slice(0, 3).map((mp) => {
                      const isActivePage =
                        isSelected && selectedPage === mp.page_number;
                      return (
                        <button
                          key={mp.page_number}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectHit(hit, mp.page_number);
                          }}
                          className={`block w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                            isActivePage
                              ? "border-indigo-300 bg-white shadow-sm"
                              : "border-slate-200/80 bg-slate-50/70 hover:border-indigo-200 hover:bg-white"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700">
                            <span>Page {mp.page_number}</span>
                          </div>
                          {mp.snippet_html && (
                            <p
                              className="snippet-html mt-0.5 line-clamp-2 text-xs leading-relaxed text-slate-600"
                              dangerouslySetInnerHTML={{
                                __html: mp.snippet_html,
                              }}
                            />
                          )}
                        </button>
                      );
                    })}

                    {hit.matched_pages.length > 3 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="text-[11px] text-slate-400">
                          More pages:
                        </span>
                        {hit.matched_pages.slice(3, 10).map((mp) => (
                          <button
                            key={mp.page_number}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectHit(hit, mp.page_number);
                            }}
                            className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-indigo-100 hover:text-indigo-700"
                          >
                            p. {mp.page_number}
                          </button>
                        ))}
                        {hit.matched_pages.length > 10 && (
                          <span className="text-[11px] text-slate-400">
                            +{hit.matched_pages.length - 10} more
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
