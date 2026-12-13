import { z } from "zod";

/**
 * Contracts for the M3 knowledge base (Technical Spec §5 knowledge_documents, §7 Knowledge base, §8.1).
 * Request schemas are .strict(): unknown keys (a client-sent company_id, storage path, status…) are rejected.
 */

export const DOCUMENT_CATEGORIES = [
  "employee_handbook",
  "leave_policy",
  "onboarding_guide",
  "working_hours_policy",
  "code_of_conduct",
  "benefits_overview",
  "hr_faq",
  "other",
] as const;
export const documentCategorySchema = z.enum(DOCUMENT_CATEGORIES);
export type DocumentCategory = z.infer<typeof documentCategorySchema>;

export const DOCUMENT_CATEGORY_LABELS: Record<DocumentCategory, string> = {
  employee_handbook: "Employee handbook",
  leave_policy: "Leave policy",
  onboarding_guide: "Onboarding guide",
  working_hours_policy: "Working hours policy",
  code_of_conduct: "Code of conduct",
  benefits_overview: "Benefits overview",
  hr_faq: "HR FAQs",
  other: "Other",
};

/** `uploading` → `queued` → `processing` → `active` | `failed`; `archived` from any state. */
export const DOCUMENT_STATUSES = [
  "uploading",
  "queued",
  "processing",
  "active",
  "failed",
  "archived",
] as const;
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

/** The only file types accepted in the MVP (PRD §5.2). Macro-enabled Word (.docm) is not one of them. */
export const KNOWLEDGE_FILE_TYPES = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
} as const;
export type KnowledgeMimeType = keyof typeof KNOWLEDGE_FILE_TYPES;
export const knowledgeMimeTypeSchema = z.enum(
  Object.keys(KNOWLEDGE_FILE_TYPES) as [KnowledgeMimeType, ...KnowledgeMimeType[]],
);

/** Default upload cap; the server's KNOWLEDGE_MAX_UPLOAD_MB is authoritative (the web uses this for a hint). */
export const DEFAULT_KNOWLEDGE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const titleSchema = z.string().trim().min(2).max(200);
const dateSchema = z.iso.date();

/** File name for display only: it never becomes part of the storage path. */
const fileNameSchema = z
  .string()
  .trim()
  .min(5)
  .max(255)
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being rejected
  .refine((n) => !/[\\/\u0000-\u001f]/.test(n), "File name must not contain path separators.");

const fileFields = {
  fileName: fileNameSchema,
  mimeType: knowledgeMimeTypeSchema,
  sizeBytes: z.number().int().positive(),
};

/** The extension must match the declared type (".pdf" for PDF, ".docx" for Word). */
function extensionMatches(v: { fileName: string; mimeType: KnowledgeMimeType }) {
  return v.fileName.toLowerCase().endsWith(`.${KNOWLEDGE_FILE_TYPES[v.mimeType]}`);
}
const extensionIssue = { message: "Only .pdf and .docx files are supported.", path: ["fileName"] };

function datesInOrder(v: { effectiveFrom?: string | null; effectiveTo?: string | null }) {
  return !v.effectiveFrom || !v.effectiveTo || v.effectiveFrom <= v.effectiveTo;
}
const dateIssue = { message: "The end date must be on or after the start date.", path: ["effectiveTo"] };

// ── Requests ─────────────────────────────────────────────────────────────────

export const createDocumentRequestSchema = z
  .object({
    title: titleSchema,
    category: documentCategorySchema,
    ...fileFields,
    effectiveFrom: dateSchema.nullable().optional(),
    effectiveTo: dateSchema.nullable().optional(),
  })
  .strict()
  .refine(extensionMatches, extensionIssue)
  .refine(datesInOrder, dateIssue);
export type CreateDocumentRequest = z.infer<typeof createDocumentRequestSchema>;

export const createDocumentVersionRequestSchema = z
  .object(fileFields)
  .strict()
  .refine(extensionMatches, extensionIssue);
export type CreateDocumentVersionRequest = z.infer<typeof createDocumentVersionRequestSchema>;

export const updateDocumentRequestSchema = z
  .object({
    title: titleSchema.optional(),
    category: documentCategorySchema.optional(),
    effectiveFrom: dateSchema.nullable().optional(),
    effectiveTo: dateSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update.")
  .refine(datesInOrder, dateIssue);
export type UpdateDocumentRequest = z.infer<typeof updateDocumentRequestSchema>;

export const listDocumentsQuerySchema = z
  .object({ includeArchived: z.enum(["true", "false"]).optional() })
  .strict();

// ── Responses ────────────────────────────────────────────────────────────────

export const knowledgeDocumentSchema = z.object({
  id: z.uuid(),
  groupId: z.uuid(),
  title: z.string(),
  category: documentCategorySchema,
  version: z.number().int().positive(),
  status: documentStatusSchema,
  mimeType: knowledgeMimeTypeSchema,
  originalFileName: z.string(),
  fileSizeBytes: z.number().int().nonnegative(),
  pageCount: z.number().int().nonnegative().nullable(),
  chunkCount: z.number().int().nonnegative(),
  /** Admin-readable reason when status is `failed`. Never contains document text or internal errors. */
  failureReason: z.string().nullable(),
  effectiveFrom: z.string().nullable(),
  effectiveTo: z.string().nullable(),
  uploadedBy: z.uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;

export const listDocumentsResponseSchema = z.object({ documents: z.array(knowledgeDocumentSchema) });
export type ListDocumentsResponse = z.infer<typeof listDocumentsResponseSchema>;

/** One-time upload target for exactly one server-chosen object path (Supabase signed upload). */
export const signedUploadSchema = z.object({
  bucket: z.string(),
  path: z.string(),
  token: z.string(),
  signedUrl: z.string(),
  maxBytes: z.number().int().positive(),
});
export type SignedUpload = z.infer<typeof signedUploadSchema>;

export const documentUploadResponseSchema = z.object({
  document: knowledgeDocumentSchema,
  upload: signedUploadSchema,
});
export type DocumentUploadResponse = z.infer<typeof documentUploadResponseSchema>;

// ── Search (M4) ──────────────────────────────────────────────────────────────

export const KNOWLEDGE_SEARCH_QUERY_MAX = 500;
export const KNOWLEDGE_SEARCH_LIMIT_MAX = 10;

/** Admin "Test search" (M4 plan §4). The query is never stored or logged. */
export const knowledgeSearchRequestSchema = z
  .object({
    query: z.string().trim().min(2).max(KNOWLEDGE_SEARCH_QUERY_MAX),
    category: documentCategorySchema.nullable().optional(),
    limit: z.number().int().min(1).max(KNOWLEDGE_SEARCH_LIMIT_MAX).optional(),
  })
  .strict();
export type KnowledgeSearchRequest = z.infer<typeof knowledgeSearchRequestSchema>;

export const knowledgeSearchResultSchema = z.object({
  chunkId: z.uuid(),
  documentId: z.uuid(),
  documentTitle: z.string(),
  category: documentCategorySchema,
  version: z.number().int().positive(),
  pageNumber: z.number().int().positive().nullable(),
  sectionTitle: z.string().nullable(),
  /** The start of the matching passage (shortened for display). */
  snippet: z.string(),
  /** Cosine similarity to the question, 0–1 (rounded). */
  similarity: z.number(),
  /** The passage also contains words from the question. */
  keywordMatch: z.boolean(),
});
export type KnowledgeSearchResult = z.infer<typeof knowledgeSearchResultSchema>;

export const knowledgeSearchResponseSchema = z.object({
  results: z.array(knowledgeSearchResultSchema),
  /** Minimum similarity a passage needed. No results = nothing relevant enough (the assistant would abstain). */
  threshold: z.number(),
});
export type KnowledgeSearchResponse = z.infer<typeof knowledgeSearchResponseSchema>;
