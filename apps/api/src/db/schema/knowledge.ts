import { bigint, date, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { DocumentCategory, DocumentStatus, KnowledgeMimeType } from "@owentech/shared";

/**
 * Typed mirror of database/migrations/0009_knowledge_documents.sql and 0010_jobs.sql (the SQL is the source
 * of truth; ADR-003). document_chunks.embedding is deliberately not mapped until M4 writes it.
 */
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const knowledgeDocuments = pgTable("knowledge_documents", {
  id: uuid("id").primaryKey(),
  companyId: uuid("company_id").notNull(),
  documentGroupId: uuid("document_group_id").notNull(),
  title: text("title").notNull(),
  category: text("category").$type<DocumentCategory>().notNull(),
  version: integer("version").notNull(),
  status: text("status").$type<DocumentStatus>().notNull(),
  storageObjectPath: text("storage_object_path").notNull(),
  mimeType: text("mime_type").$type<KnowledgeMimeType>().notNull(),
  originalFileName: text("original_file_name").notNull(),
  fileSizeBytes: bigint("file_size_bytes", { mode: "number" }).notNull(),
  sha256: text("sha256"),
  pageCount: integer("page_count"),
  failureCode: text("failure_code"),
  failureReason: text("failure_reason"),
  effectiveFrom: date("effective_from", { mode: "string" }),
  effectiveTo: date("effective_to", { mode: "string" }),
  uploadedBy: uuid("uploaded_by"),
  archivedAt: ts("archived_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const documentChunks = pgTable("document_chunks", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  documentId: uuid("document_id").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  contentText: text("content_text").notNull(),
  pageNumber: integer("page_number"),
  sectionTitle: text("section_title"),
  tokenCount: integer("token_count").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead" | "cancelled";

export const jobs = pgTable("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  type: text("type").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull(),
  // Database defaults (migration 0010); Drizzle sends DEFAULT when these are omitted.
  status: text("status").$type<JobStatus>().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  runAfter: ts("run_after").notNull().defaultNow(),
  lockedUntil: ts("locked_until"),
  lockedBy: text("locked_by"),
  lastErrorCode: text("last_error_code"),
  correlationId: text("correlation_id"),
  finishedAt: ts("finished_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
