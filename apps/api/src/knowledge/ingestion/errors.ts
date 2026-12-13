/**
 * Ingestion failures (M3 plan §4). Each code maps to ONE fixed, admin-readable message. Messages never contain
 * document text, file names, parser output or internal error details, so they are safe to store in
 * knowledge_documents.failure_reason and show in the UI.
 */
export const INGESTION_FAILURES = {
  upload_missing: "The file was not found in storage. Upload it again.",
  file_too_large: "The file is larger than the upload limit.",
  unsupported_type: "Only PDF and Word (.docx) files are supported.",
  type_mismatch: "The file's contents don't match its type. Save it again as PDF or .docx and upload it.",
  macro_enabled:
    "Macro-enabled Word files (.docm) are not accepted. Save it as a normal .docx and upload it.",
  encrypted: "The file is password-protected or encrypted. Remove the protection and upload it again.",
  corrupt: "The file is damaged or could not be read. Open it, save it again and upload it.",
  too_many_pages: "The document has more pages than the limit allows. Split it into smaller documents.",
  zip_bomb: "The Word file's internal structure is unusually large and was rejected for safety.",
  no_text:
    "No text could be extracted. Scanned documents aren't supported yet. Upload a document with selectable text.",
  sensitive_id_numbers:
    "This document appears to contain South African ID numbers. Remove personal information and upload it again.",
  too_many_chunks: "The document is too long to index. Split it into smaller documents.",
  timeout: "Processing took too long. Try a smaller document.",
  retries_exhausted: "The document couldn't be processed after several attempts. Upload it again.",
  replaced_before_upload: "A newer version was started before this upload finished.",
  storage_unavailable: "File storage was unavailable. Try again.",
  // M4: the embedding provider failed (outage, rate limit, configuration). Retried before this is shown.
  embedding_unavailable: "The search index couldn't be built. Try again later.",
} as const;

export type IngestionFailureCode = keyof typeof INGESTION_FAILURES;

export class IngestionError extends Error {
  readonly code: IngestionFailureCode;
  /** Permanent failures fail the document at once; transient ones (storage/network) are retried. */
  readonly permanent: boolean;

  constructor(code: IngestionFailureCode, permanent = true) {
    super(INGESTION_FAILURES[code]);
    this.name = "IngestionError";
    this.code = code;
    this.permanent = permanent;
  }
}

export function failureMessage(code: IngestionFailureCode): string {
  return INGESTION_FAILURES[code];
}
