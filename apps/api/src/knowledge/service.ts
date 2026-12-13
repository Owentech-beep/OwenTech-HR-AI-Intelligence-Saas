import { randomBytes, randomUUID } from "node:crypto";
import {
  KNOWLEDGE_FILE_TYPES,
  type CreateDocumentRequest,
  type CreateDocumentVersionRequest,
  type DocumentUploadResponse,
  type KnowledgeDocument,
  type KnowledgeMimeType,
  type UpdateDocumentRequest,
} from "@owentech/shared";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import type { TenantContext } from "../tenancy/types";
import { failureMessage } from "./ingestion/errors";
import { StorageUnavailableError, type DocumentStorage } from "./storage";
import { INGEST_JOB_TYPE, ingestJobKey, type DocumentRecord, type KnowledgeStore } from "./types";

export interface KnowledgeConfig {
  maxUploadBytes: number;
}

export interface KnowledgeServiceDeps {
  store: KnowledgeStore;
  storage: DocumentStorage;
  logger: Logger;
  config: KnowledgeConfig;
  now?: () => Date;
}

const notFound = () => new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
const IN_FLIGHT = new Set(["queued", "processing"]);

/**
 * The ONLY place storage paths are made: "<company_id>/<document_id>/v<version>/<128-bit random>.<ext>".
 * Nothing from the request (file name, title) is used, and the database re-checks the shape (migration 0009).
 */
export function storagePathFor(
  companyId: string,
  documentId: string,
  version: number,
  mime: KnowledgeMimeType,
) {
  return `${companyId}/${documentId}/v${version}/${randomBytes(16).toString("hex")}.${KNOWLEDGE_FILE_TYPES[mime]}`;
}

export function toKnowledgeDocument(r: DocumentRecord): KnowledgeDocument {
  return {
    id: r.id,
    groupId: r.groupId,
    title: r.title,
    category: r.category,
    version: r.version,
    status: r.status,
    mimeType: r.mimeType,
    originalFileName: r.originalFileName,
    fileSizeBytes: r.fileSizeBytes,
    pageCount: r.pageCount,
    chunkCount: r.chunkCount,
    failureReason: r.status === "failed" ? r.failureReason : null,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    uploadedBy: r.uploadedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function createKnowledgeService({
  store,
  storage,
  logger,
  config,
  now = () => new Date(),
}: KnowledgeServiceDeps) {
  const tooLarge = () =>
    new AppError(
      "PAYLOAD_TOO_LARGE",
      `Files may be at most ${Math.floor(config.maxUploadBytes / (1024 * 1024))} MB.`,
    );

  /** Signs the upload for a freshly inserted row; if storage is down, the row is failed and 503 returned. */
  async function signUpload(
    ctx: TenantContext,
    doc: DocumentRecord,
    requestId: string,
  ): Promise<DocumentUploadResponse> {
    try {
      const signed = await storage.createSignedUpload(doc.storagePath);
      if (signed.path !== doc.storagePath) throw new StorageUnavailableError();
      return {
        document: toKnowledgeDocument(doc),
        upload: {
          bucket: storage.bucket,
          path: signed.path,
          token: signed.token,
          signedUrl: signed.signedUrl,
          maxBytes: config.maxUploadBytes,
        },
      };
    } catch (err) {
      logger.error({ requestId, err }, "could not create a signed upload URL");
      await store
        .asTenant(ctx, (s) =>
          s.updateDocument(doc.id, {
            status: "failed",
            failureCode: "storage_unavailable",
            failureReason: failureMessage("storage_unavailable"),
          }),
        )
        .catch((e: unknown) => logger.error({ requestId, err: e }, "could not mark the document failed"));
      throw new AppError("SERVICE_UNAVAILABLE", "File storage is unavailable. Please try again shortly.");
    }
  }

  return {
    async list(ctx: TenantContext, includeArchived: boolean) {
      const docs = await store.asTenant(ctx, (s) => s.listDocuments({ includeArchived }));
      return { documents: docs.map(toKnowledgeDocument) };
    },

    async get(ctx: TenantContext, id: string) {
      const doc = await store.asTenant(ctx, (s) => s.getDocument(id));
      if (!doc) throw notFound();
      return toKnowledgeDocument(doc);
    },

    /** Creates version 1 of a new document in `uploading` and returns a signed upload for its path. */
    async create(ctx: TenantContext, body: CreateDocumentRequest, requestId: string) {
      if (body.sizeBytes > config.maxUploadBytes) throw tooLarge();
      const id = randomUUID();
      const doc = await store.asTenant(ctx, async (s) => {
        const inserted = await s.insertDocument({
          id,
          groupId: id,
          title: body.title,
          category: body.category,
          version: 1,
          storagePath: storagePathFor(ctx.companyId, id, 1, body.mimeType),
          mimeType: body.mimeType,
          originalFileName: body.fileName,
          fileSizeBytes: body.sizeBytes,
          effectiveFrom: body.effectiveFrom ?? null,
          effectiveTo: body.effectiveTo ?? null,
        });
        await s.recordAudit({
          action: "document.upload_created",
          targetType: "knowledge_document",
          targetId: id,
          metadata: {
            version: 1,
            category: body.category,
            mimeType: body.mimeType,
            fileSizeBytes: body.sizeBytes,
          },
          requestId,
        });
        return inserted;
      });
      return signUpload(ctx, doc, requestId);
    },

    /**
     * Starts a new version of the document's group. A version still being processed blocks this (409); an
     * upload that was started but never finished is failed and replaced.
     */
    async createVersion(
      ctx: TenantContext,
      id: string,
      body: CreateDocumentVersionRequest,
      requestId: string,
    ) {
      if (body.sizeBytes > config.maxUploadBytes) throw tooLarge();
      const newId = randomUUID();
      const doc = await store.asTenant(ctx, async (s) => {
        const target = await s.getDocument(id);
        if (!target) throw notFound();
        const group = await s.lockGroup(target.groupId);
        if (group.every((g) => g.status === "archived")) {
          throw new AppError("CONFLICT", "This document is archived. Upload it as a new document instead.");
        }
        if (group.some((g) => IN_FLIGHT.has(g.status))) {
          throw new AppError(
            "CONFLICT",
            "A version of this document is still being processed. Try again shortly.",
          );
        }
        let replacedUploadId: string | null = null;
        for (const g of group.filter((x) => x.status === "uploading")) {
          await s.updateDocument(g.id, {
            status: "failed",
            failureCode: "replaced_before_upload",
            failureReason: failureMessage("replaced_before_upload"),
          });
          replacedUploadId = g.id;
        }
        const latest = group[group.length - 1]!;
        const version = latest.version + 1;
        const inserted = await s.insertDocument({
          id: newId,
          groupId: target.groupId,
          title: latest.title,
          category: latest.category,
          version,
          storagePath: storagePathFor(ctx.companyId, newId, version, body.mimeType),
          mimeType: body.mimeType,
          originalFileName: body.fileName,
          fileSizeBytes: body.sizeBytes,
          effectiveFrom: latest.effectiveFrom,
          effectiveTo: latest.effectiveTo,
        });
        await s.recordAudit({
          action: "document.version_created",
          targetType: "knowledge_document",
          targetId: newId,
          metadata: { version, ...(replacedUploadId ? { replacedUploadId } : {}) },
          requestId,
        });
        return inserted;
      });
      return signUpload(ctx, doc, requestId);
    },

    /**
     * Called by the browser after the upload: checks the object really exists within the size limit, then
     * queues exactly one ingestion job. Repeating it is harmless.
     */
    async requestIngest(ctx: TenantContext, id: string, requestId: string) {
      const current = await store.asTenant(ctx, (s) => s.getDocument(id));
      if (!current) throw notFound();
      if (current.status !== "uploading") {
        if (current.status === "archived" || current.status === "failed") {
          throw new AppError("CONFLICT", "This document can't be processed. Upload a new version instead.");
        }
        return toKnowledgeDocument(current); // queued / processing / active: already requested
      }

      let object: Awaited<ReturnType<DocumentStorage["stat"]>>;
      try {
        object = await storage.stat(current.storagePath);
      } catch (err) {
        logger.error({ requestId, err }, "could not check the uploaded object");
        throw new AppError("SERVICE_UNAVAILABLE", "File storage is unavailable. Please try again shortly.");
      }
      if (!object || object.size === 0) {
        throw new AppError("CONFLICT", "The file hasn't been uploaded yet. Upload it, then try again.");
      }

      const doc = await store.asTenant(ctx, async (s) => {
        const locked = await s.getDocument(id, { lock: true });
        if (!locked) throw notFound();
        if (locked.status !== "uploading") return locked; // a concurrent request got there first
        if (object.size > config.maxUploadBytes) {
          const failed = await s.updateDocument(id, {
            status: "failed",
            failureCode: "file_too_large",
            failureReason: failureMessage("file_too_large"),
          });
          await s.recordAudit({
            action: "document.ingest_failed",
            targetType: "knowledge_document",
            targetId: id,
            metadata: { version: locked.version, failureCode: "file_too_large", attempts: 0 },
            requestId,
          });
          return failed!;
        }
        const queued = await s.updateDocument(id, { status: "queued" });
        await s.enqueueJob({
          type: INGEST_JOB_TYPE,
          idempotencyKey: ingestJobKey(id),
          payload: { documentId: id },
          correlationId: requestId.slice(0, 64),
        });
        await s.recordAudit({
          action: "document.ingest_requested",
          targetType: "knowledge_document",
          targetId: id,
          metadata: { version: locked.version },
          requestId,
        });
        return queued!;
      });
      return toKnowledgeDocument(doc);
    },

    async update(ctx: TenantContext, id: string, body: UpdateDocumentRequest, requestId: string) {
      const doc = await store.asTenant(ctx, async (s) => {
        const current = await s.getDocument(id, { lock: true });
        if (!current) throw notFound();
        if (current.status === "archived")
          throw new AppError("CONFLICT", "Archived documents can't be edited.");
        const from = body.effectiveFrom !== undefined ? body.effectiveFrom : current.effectiveFrom;
        const to = body.effectiveTo !== undefined ? body.effectiveTo : current.effectiveTo;
        if (from && to && to < from) {
          throw new AppError("VALIDATION_FAILED", "The end date must be on or after the start date.");
        }
        const updated = await s.updateDocument(id, body);
        await s.recordAudit({
          action: "document.updated",
          targetType: "knowledge_document",
          targetId: id,
          metadata: { fields: Object.keys(body).sort() },
          requestId,
        });
        return updated!;
      });
      return toKnowledgeDocument(doc);
    },

    /**
     * Archives the whole document (every version): chunks deleted, queued jobs cancelled, files kept in
     * private storage until the retention decision (C6). Archiving twice is a no-op.
     */
    async archive(ctx: TenantContext, id: string, requestId: string) {
      await store.asTenant(ctx, async (s) => {
        const target = await s.getDocument(id);
        if (!target) throw notFound();
        const group = await s.lockGroup(target.groupId);
        const open = group.filter((g) => g.status !== "archived");
        if (open.length === 0) return;
        const at = now();
        for (const g of open) await s.updateDocument(g.id, { status: "archived", archivedAt: at });
        await s.deleteChunks(group.map((g) => g.id));
        await s.cancelQueuedJobs(open.map((g) => ingestJobKey(g.id)));
        await s.recordAudit({
          action: "document.archived",
          targetType: "knowledge_document",
          targetId: target.groupId,
          metadata: { versions: open.map((g) => String(g.version)) },
          requestId,
        });
      });
    },
  };
}

export type KnowledgeService = ReturnType<typeof createKnowledgeService>;
