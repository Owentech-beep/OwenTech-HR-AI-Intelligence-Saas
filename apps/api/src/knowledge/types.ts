import type { ModelPrice } from "../ai/pricing";
import type { UsageEventInput } from "../assistant/types";
import type { DocumentCategory, DocumentStatus, KnowledgeMimeType } from "@owentech/shared";
import type { AuditEventInput } from "../audit/audit";
import type { TenantContext } from "../tenancy/types";
import type { IngestionFailureCode } from "./ingestion/errors";

/** Job type for document ingestion; idempotency key is `document.ingest:<document id>`. */
export const INGEST_JOB_TYPE = "document.ingest";
export const ingestJobKey = (documentId: string) => `${INGEST_JOB_TYPE}:${documentId}`;

/** Job type that embeds an active document's chunks in place (M4 backfill, future re-embedding). */
export const EMBED_JOB_TYPE = "document.embed";

export interface DocumentRecord {
  id: string;
  groupId: string;
  title: string;
  category: DocumentCategory;
  version: number;
  status: DocumentStatus;
  storagePath: string;
  mimeType: KnowledgeMimeType;
  originalFileName: string;
  fileSizeBytes: number;
  sha256: string | null;
  pageCount: number | null;
  chunkCount: number;
  failureCode: string | null;
  failureReason: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  uploadedBy: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewDocument {
  id: string;
  groupId: string;
  title: string;
  category: DocumentCategory;
  version: number;
  storagePath: string;
  mimeType: KnowledgeMimeType;
  originalFileName: string;
  fileSizeBytes: number;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

/** What the API role may change (column grants + status guard in migration 0011 enforce the same). */
export interface ApiDocumentPatch {
  title?: string;
  category?: DocumentCategory;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  status?: "queued" | "failed" | "archived";
  failureCode?: IngestionFailureCode | null;
  failureReason?: string | null;
  archivedAt?: Date | null;
}

/** Tenant-scoped knowledge queries for user requests (runs as app_api with ctx.companyId). */
export interface KnowledgeScope {
  readonly ctx: TenantContext;
  listDocuments(opts: { includeArchived: boolean }): Promise<DocumentRecord[]>;
  getDocument(id: string, opts?: { lock?: boolean }): Promise<DocumentRecord | null>;
  /** All versions of a group, locked FOR UPDATE in version order. */
  lockGroup(groupId: string): Promise<DocumentRecord[]>;
  insertDocument(doc: NewDocument): Promise<DocumentRecord>;
  updateDocument(id: string, patch: ApiDocumentPatch): Promise<DocumentRecord | null>;
  deleteChunks(documentIds: string[]): Promise<number>;
  /** Inserts the job unless one with this idempotency key exists. Returns true when created. */
  enqueueJob(job: {
    type: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    correlationId: string | null;
  }): Promise<boolean>;
  cancelQueuedJobs(idempotencyKeys: string[]): Promise<number>;
  recordAudit(event: AuditEventInput): Promise<void>;
  /**
   * Hybrid search over this company's ACTIVE, currently effective documents (M4 plan §4). The company filter
   * and status filter are in the SQL itself (plus RLS); results below `minSimilarity` are never returned.
   */
  searchChunks(search: ChunkSearch): Promise<ChunkHit[]>;
}

export interface ChunkSearch {
  /** Query embedding (EMBEDDING_DIMENSION numbers). */
  vector: number[];
  /** Raw query text, for keyword matching only. */
  text: string;
  category: DocumentCategory | null;
  limit: number;
  minSimilarity: number;
  /** Candidates taken from each ranking before fusion. */
  candidates: number;
  /** "Today" for effective-date filtering (YYYY-MM-DD). */
  today: string;
}

export interface ChunkHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  category: DocumentCategory;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  text: string;
  /** Cosine similarity to the query (1 = same direction). */
  similarity: number;
  keywordMatch: boolean;
  /** Reciprocal-rank-fusion score used for ordering. */
  score: number;
}

export interface KnowledgeStore {
  asTenant<T>(ctx: TenantContext, fn: (scope: KnowledgeScope) => Promise<T>): Promise<T>;
}

// ── Worker side ──────────────────────────────────────────────────────────────

export interface ClaimedJob {
  id: string;
  companyId: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  correlationId: string | null;
  /** Lease expired on the final attempt: dead-letter it, don't run it again. */
  exhausted: boolean;
}

export interface ChunkInput {
  index: number;
  text: string;
  tokenCount: number;
  pageNumber: number | null;
  sectionTitle: string | null;
}

/** A chunk ready to store: its text plus its embedding. */
export interface EmbeddedChunk extends ChunkInput {
  embedding: number[];
}

export interface WorkerDocumentPatch {
  status?: "processing" | "active" | "failed" | "queued" | "archived";
  sha256?: string;
  pageCount?: number | null;
  failureCode?: string | null;
  failureReason?: string | null;
  archivedAt?: Date | null;
}

/** Queries for one job's company (runs as app_worker with app.company_id = the job's company). */
export interface WorkerScope {
  readonly companyId: string;
  getDocument(id: string, opts?: { lock?: boolean }): Promise<DocumentRecord | null>;
  /** The active version(s) of a group other than `exceptId`, locked FOR UPDATE. */
  lockActiveInGroup(groupId: string, exceptId: string): Promise<DocumentRecord[]>;
  updateDocument(id: string, patch: WorkerDocumentPatch): Promise<DocumentRecord | null>;
  deleteChunks(documentId: string): Promise<number>;
  /** Stores chunks WITH their embeddings (an active document never has chunks without vectors). */
  insertChunks(documentId: string, chunks: EmbeddedChunk[], model: string): Promise<void>;
  /** Chunks of a document without an embedding from `model` (backfill / model change), in index order. */
  listChunksToEmbed(documentId: string, model: string): Promise<{ id: string; text: string }[]>;
  /** Sets embeddings on existing chunks of this document. Returns the number of chunks updated. */
  setChunkEmbeddings(
    documentId: string,
    items: { id: string; embedding: number[] }[],
    model: string,
  ): Promise<number>;
  /**
   * Finishes or reschedules the job, only if this worker still holds its lease. Returns false when the lease
   * was lost (another worker took the job over), in which case the caller must roll back.
   */
  finishJob(
    jobId: string,
    workerId: string,
    outcome:
      | { status: "succeeded" | "failed" | "dead" | "cancelled"; errorCode?: string | null }
      | { status: "queued"; runAfter: Date; errorCode: string },
  ): Promise<boolean>;
  recordAudit(event: AuditEventInput): Promise<void>;
  /**
   * M6: email addresses of the given users who are ACTIVE members of this company (app.member_emails). Used
   * only to send notify.email jobs; addresses are never logged or stored.
   */
  memberEmails(userIds: string[]): Promise<{ userId: string; email: string }[]>;
  /** M7: Voyage price rows in effect now (newest version of each model). */
  listActivePrices(provider: "voyage"): Promise<ModelPrice[]>;
  /** M7: meters a document embedding (costed for OwenTech; doesn't count toward the customer's allowance). */
  recordUsage(event: UsageEventInput): Promise<void>;
}

export interface WorkerStore {
  claimNextJob(workerId: string, types: string[], leaseSeconds: number): Promise<ClaimedJob | null>;
  asCompany<T>(companyId: string, fn: (scope: WorkerScope) => Promise<T>): Promise<T>;
}
