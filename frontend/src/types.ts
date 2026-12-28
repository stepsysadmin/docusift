export type DocumentStatus = "queued" | "processing" | "indexed" | "failed";

export interface DocumentItem {
  id: string;
  sha256: string;
  title: string;
  filename: string;
  stored_path: string;
  source: "upload" | "inbox" | string;
  source_path: string | null;
  file_size: number;
  page_count: number;
  status: DocumentStatus;
  ocr_applied: boolean;
  ocr_pages: number;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export interface StatsResponse {
  total_documents: number;
  indexed_documents: number;
  pending_documents: number;
  failed_documents: number;
  ocr_documents: number;
  total_pages: number;
  total_bytes: number;
  ocr_languages: string;
  inbox_mode: string;
  inbox_dir: string;
}

export interface MatchedPage {
  page_number: number;
  snippet_html: string;
  matched_terms: string[];
  has_content_match?: boolean;
}

export interface SearchHit {
  doc_id: string;
  title: string;
  title_highlighted: string;
  filename: string;
  filename_highlighted: string;
  page_count: number;
  ocr_applied: boolean;
  ocr_pages?: number;
  uploaded_at: number;
  created_at?: number;
  file_size?: number;
  source?: string;
  status?: DocumentStatus;
  matched_pages: MatchedPage[];
  matched_terms: string[];
}

export interface SearchResponse {
  query: string;
  processing_time_ms: number;
  estimated_total_page_hits: number;
  total_documents: number;
  total_matching_pages: number;
  hits: SearchHit[];
}

export interface DocumentMatchesResponse {
  doc_id: string;
  query: string;
  processing_time_ms: number;
  matched_pages: MatchedPage[];
  matched_terms: string[];
}

export interface DocumentPageText {
  page_number: number;
  content: string;
}

export interface UploadResponse {
  uploaded: Array<{
    document: DocumentItem;
    duplicate: boolean;
  }>;
  errors: Array<{
    filename: string;
    error: string;
  }>;
}
