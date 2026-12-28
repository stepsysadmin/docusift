import type {
  DocumentItem,
  DocumentMatchesResponse,
  DocumentPageText,
  SearchResponse,
  StatsResponse,
  UploadResponse,
} from "./types";

const BASE = "/api";

async function handleJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function fetchStats(): Promise<StatsResponse> {
  const res = await fetch(`${BASE}/stats`);
  return handleJson<StatsResponse>(res);
}

export async function fetchDocuments(params?: {
  status?: string;
  ocrOnly?: boolean;
}): Promise<{ documents: DocumentItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.ocrOnly) qs.set("ocr_only", "true");
  const query = qs.toString();
  const res = await fetch(`${BASE}/documents${query ? `?${query}` : ""}`);
  return handleJson(res);
}

export async function fetchDocument(docId: string): Promise<DocumentItem> {
  const res = await fetch(`${BASE}/documents/${encodeURIComponent(docId)}`);
  return handleJson<DocumentItem>(res);
}

export async function fetchDocumentPages(
  docId: string
): Promise<{ doc_id: string; pages: DocumentPageText[] }> {
  const res = await fetch(
    `${BASE}/documents/${encodeURIComponent(docId)}/pages`
  );
  return handleJson(res);
}

export async function searchDocuments(
  query: string,
  opts?: { ocrOnly?: boolean; signal?: AbortSignal }
): Promise<SearchResponse> {
  const qs = new URLSearchParams({ q: query });
  if (opts?.ocrOnly) qs.set("ocr_only", "true");
  const res = await fetch(`${BASE}/search?${qs.toString()}`, {
    signal: opts?.signal,
  });
  return handleJson<SearchResponse>(res);
}

export async function fetchDocumentMatches(
  docId: string,
  query: string,
  signal?: AbortSignal
): Promise<DocumentMatchesResponse> {
  const qs = new URLSearchParams({ q: query });
  const res = await fetch(
    `${BASE}/documents/${encodeURIComponent(docId)}/matches?${qs.toString()}`,
    { signal }
  );
  return handleJson<DocumentMatchesResponse>(res);
}

export async function uploadPdfs(files: File[]): Promise<UploadResponse> {
  const form = new FormData();
  for (const file of files) {
    form.append("files", file);
  }
  const res = await fetch(`${BASE}/documents/upload`, {
    method: "POST",
    body: form,
  });
  return handleJson<UploadResponse>(res);
}

export async function renameDocument(
  docId: string,
  title: string
): Promise<DocumentItem> {
  const res = await fetch(`${BASE}/documents/${encodeURIComponent(docId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  return handleJson<DocumentItem>(res);
}

export async function reindexDocument(
  docId: string,
  forceOcr = false
): Promise<DocumentItem> {
  const qs = forceOcr ? "?force_ocr=true" : "";
  const res = await fetch(
    `${BASE}/documents/${encodeURIComponent(docId)}/reindex${qs}`,
    { method: "POST" }
  );
  return handleJson<DocumentItem>(res);
}

export async function retryAllFailed(): Promise<{
  retried: number;
  ids: string[];
}> {
  const res = await fetch(`${BASE}/documents/retry-failed`, {
    method: "POST",
  });
  return handleJson(res);
}

export async function deleteDocument(docId: string): Promise<void> {
  const res = await fetch(`${BASE}/documents/${encodeURIComponent(docId)}`, {
    method: "DELETE",
  });
  await handleJson(res);
}

export async function scanInbox(): Promise<{
  ingested: number;
  duplicates: number;
  failed: number;
  pending_settle: number;
}> {
  const res = await fetch(`${BASE}/inbox/scan`, { method: "POST" });
  return handleJson(res);
}

export function getDocumentViewUrl(docId: string, version?: number): string {
  const v = version ? `?v=${Math.floor(version)}` : "";
  return `${BASE}/documents/${encodeURIComponent(docId)}/file${v}`;
}

export function getDocumentDownloadUrl(docId: string): string {
  return `${BASE}/documents/${encodeURIComponent(docId)}/download`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}
