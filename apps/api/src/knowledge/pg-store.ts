import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database, Executor } from "../db/client";
import { withTenant, withWorker } from "../db/scoped";
import { auditEvents, documentChunks, jobs, knowledgeDocuments } from "../db/schema";
import { prepareAuditEvent } from "../audit/audit";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import type { TenantContext } from "../tenancy/types";
import type {
  ClaimedJob,
  DocumentRecord,
  KnowledgeScope,
  KnowledgeStore,
  WorkerScope,
  WorkerStore,
} from "./types";

/** Status-guard violations (migration 0011) surface as 409s; everything else as in M2. */
export function mapKnowledgeDbError(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (code === "OTKD1" || code === "OTKD2") {
    return new AppError("CONFLICT", "The document can't be changed in its current state.");
  }
  return mapDbError(err);
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapKnowledgeDbError(err);
  }
}

const d = knowledgeDocuments;

/** Every column the API shows, plus the chunk count (same company, in SQL). */
const documentColumns = {
  id: d.id,
  groupId: d.documentGroupId,
  title: d.title,
  category: d.category,
  version: d.version,
  status: d.status,
  storagePath: d.storageObjectPath,
  mimeType: d.mimeType,
  originalFileName: d.originalFileName,
  fileSizeBytes: d.fileSizeBytes,
  sha256: d.sha256,
  pageCount: d.pageCount,
  // Fully qualified on purpose: Drizzle renders ${d.id} unqualified ("id") in a single-table select, which
  // inside this subquery would resolve to the chunk's own column and always count 0.
  chunkCount: sql<number>`(select count(*)::int from public.document_chunks c
    where c.company_id = "knowledge_documents"."company_id"
      and c.document_id = "knowledge_documents"."id")`.mapWith(Number),
  failureCode: d.failureCode,
  failureReason: d.failureReason,
  effectiveFrom: d.effectiveFrom,
  effectiveTo: d.effectiveTo,
  uploadedBy: d.uploadedBy,
  archivedAt: d.archivedAt,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
};

async function selectDocument(
  tx: Executor,
  companyId: string,
  id: string,
  lock = false,
): Promise<DocumentRecord | null> {
  const q = tx
    .select(documentColumns)
    .from(d)
    .where(and(eq(d.companyId, companyId), eq(d.id, id)));
  const rows = lock ? await q.for("update", { of: d }) : await q;
  return (rows[0] as DocumentRecord | undefined) ?? null;
}

function knowledgeScope(tx: Executor, ctx: TenantContext): KnowledgeScope {
  const cid = ctx.companyId;
  return {
    ctx,

    async listDocuments({ includeArchived }) {
      const rows = await tx
        .select(documentColumns)
        .from(d)
        .where(includeArchived ? eq(d.companyId, cid) : and(eq(d.companyId, cid), ne(d.status, "archived")))
        .orderBy(desc(d.updatedAt), asc(d.id))
        .limit(1000);
      return rows as DocumentRecord[];
    },

    getDocument: (id, opts) => selectDocument(tx, cid, id, opts?.lock),

    async lockGroup(groupId) {
      const rows = await tx
        .select(documentColumns)
        .from(d)
        .where(and(eq(d.companyId, cid), eq(d.documentGroupId, groupId)))
        .orderBy(asc(d.version))
        .for("update", { of: d });
      return rows as DocumentRecord[];
    },

    async insertDocument(doc) {
      // Raw SQL on purpose (as in M2): app_api's INSERT grant is column-scoped, and Drizzle's insert names
      // every column (sending DEFAULT for the rest), which Postgres rejects as "permission denied".
      await tx.execute(sql`insert into public.knowledge_documents
        (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
         original_file_name, file_size_bytes, effective_from, effective_to, uploaded_by)
        values (${doc.id}, ${cid}, ${doc.groupId}, ${doc.title}, ${doc.category}, ${doc.version}, 'uploading',
                ${doc.storagePath}, ${doc.mimeType}, ${doc.originalFileName}, ${doc.fileSizeBytes},
                ${doc.effectiveFrom}::date, ${doc.effectiveTo}::date, ${ctx.userId})`);
      const row = await selectDocument(tx, cid, doc.id);
      if (!row) throw new Error("inserted document not visible");
      return row;
    },

    async updateDocument(id, patch) {
      const set: Partial<typeof d.$inferInsert> = {};
      if (patch.title !== undefined) set.title = patch.title;
      if (patch.category !== undefined) set.category = patch.category;
      if (patch.effectiveFrom !== undefined) set.effectiveFrom = patch.effectiveFrom;
      if (patch.effectiveTo !== undefined) set.effectiveTo = patch.effectiveTo;
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.failureCode !== undefined) set.failureCode = patch.failureCode;
      if (patch.failureReason !== undefined) set.failureReason = patch.failureReason;
      if (patch.archivedAt !== undefined) set.archivedAt = patch.archivedAt;
      const updated = await tx
        .update(d)
        .set(set)
        .where(and(eq(d.companyId, cid), eq(d.id, id)))
        .returning({ id: d.id });
      if (!updated[0]) return null;
      return selectDocument(tx, cid, id);
    },

    async deleteChunks(documentIds) {
      if (documentIds.length === 0) return 0;
      const rows = await tx
        .delete(documentChunks)
        .where(and(eq(documentChunks.companyId, cid), inArray(documentChunks.documentId, documentIds)))
        .returning({ id: documentChunks.id });
      return rows.length;
    },

    async enqueueJob(job) {
      // Raw SQL: column-scoped INSERT grant (see insertDocument).
      const rows = (await tx.execute(sql`insert into public.jobs
          (company_id, type, idempotency_key, payload_json, correlation_id)
        values (${cid}, ${job.type}, ${job.idempotencyKey}, ${JSON.stringify(job.payload)}::jsonb, ${job.correlationId})
        on conflict (company_id, idempotency_key) do nothing
        returning id`)) as unknown as { id: string }[];
      return rows.length > 0;
    },

    async cancelQueuedJobs(keys) {
      if (keys.length === 0) return 0;
      const rows = await tx
        .update(jobs)
        .set({ status: "cancelled", finishedAt: new Date() })
        .where(and(eq(jobs.companyId, cid), eq(jobs.status, "queued"), inArray(jobs.idempotencyKey, keys)))
        .returning({ id: jobs.id });
      return rows.length;
    },

    async recordAudit(event) {
      await tx
        .insert(auditEvents)
        .values({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
    },
  };
}

/** Postgres-backed knowledge store for user requests: withTenant (SET LOCAL ROLE app_api + context). */
export class PgKnowledgeStore implements KnowledgeStore {
  constructor(private readonly database: Database) {}

  asTenant<T>(ctx: TenantContext, fn: (scope: KnowledgeScope) => Promise<T>): Promise<T> {
    return guard(withTenant(this.database, ctx, (tx) => fn(knowledgeScope(tx, ctx))));
  }
}

// ── Worker ───────────────────────────────────────────────────────────────────

function workerScope(tx: Executor, companyId: string): WorkerScope {
  return {
    companyId,

    getDocument: (id, opts) => selectDocument(tx, companyId, id, opts?.lock),

    async lockActiveInGroup(groupId, exceptId) {
      const rows = await tx
        .select(documentColumns)
        .from(d)
        .where(
          and(
            eq(d.companyId, companyId),
            eq(d.documentGroupId, groupId),
            eq(d.status, "active"),
            ne(d.id, exceptId),
          ),
        )
        .for("update", { of: d });
      return rows as DocumentRecord[];
    },

    async updateDocument(id, patch) {
      const set: Partial<typeof d.$inferInsert> = {};
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.sha256 !== undefined) set.sha256 = patch.sha256;
      if (patch.pageCount !== undefined) set.pageCount = patch.pageCount;
      if (patch.failureCode !== undefined) set.failureCode = patch.failureCode;
      if (patch.failureReason !== undefined) set.failureReason = patch.failureReason;
      if (patch.archivedAt !== undefined) set.archivedAt = patch.archivedAt;
      const updated = await tx
        .update(d)
        .set(set)
        .where(and(eq(d.companyId, companyId), eq(d.id, id)))
        .returning({ id: d.id });
      if (!updated[0]) return null;
      return selectDocument(tx, companyId, id);
    },

    async deleteChunks(documentId) {
      const rows = await tx
        .delete(documentChunks)
        .where(and(eq(documentChunks.companyId, companyId), eq(documentChunks.documentId, documentId)))
        .returning({ id: documentChunks.id });
      return rows.length;
    },

    async insertChunks(documentId, chunks) {
      // Raw SQL: column-scoped INSERT grant (see insertDocument). Batches keep each statement well under
      // Postgres' parameter limit.
      for (let i = 0; i < chunks.length; i += 200) {
        const values = sql.join(
          chunks
            .slice(i, i + 200)
            .map(
              (c) =>
                sql`(${companyId}, ${documentId}, ${c.index}, ${c.text}, ${c.pageNumber}, ${c.sectionTitle}, ${c.tokenCount})`,
            ),
          sql`, `,
        );
        await tx.execute(sql`insert into public.document_chunks
          (company_id, document_id, chunk_index, content_text, page_number, section_title, token_count)
          values ${values}`);
      }
    },

    async finishJob(jobId, workerId, outcome) {
      const owned = and(
        eq(jobs.companyId, companyId),
        eq(jobs.id, jobId),
        eq(jobs.status, "running"),
        eq(jobs.lockedBy, workerId),
      );
      const set: Partial<typeof jobs.$inferInsert> =
        outcome.status === "queued"
          ? {
              status: "queued",
              runAfter: outcome.runAfter,
              lockedUntil: null,
              lockedBy: null,
              lastErrorCode: outcome.errorCode,
            }
          : {
              status: outcome.status,
              lockedUntil: null,
              lockedBy: null,
              lastErrorCode: outcome.errorCode ?? null,
              finishedAt: new Date(),
            };
      const rows = await tx.update(jobs).set(set).where(owned).returning({ id: jobs.id });
      return rows.length > 0;
    },

    async recordAudit(event) {
      await tx.insert(auditEvents).values({ ...prepareAuditEvent(event), companyId, actorUserId: null });
    },
  };
}

interface ClaimRow extends Record<string, unknown> {
  job_id: string;
  job_company_id: string;
  job_type: string;
  job_payload: Record<string, unknown> | string;
  job_attempts: number;
  job_max_attempts: number;
  job_correlation_id: string | null;
  job_exhausted: boolean;
}

/** Postgres-backed worker store: withWorker (SET LOCAL ROLE app_worker + the job's company). */
export class PgWorkerStore implements WorkerStore {
  constructor(private readonly database: Database) {}

  async claimNextJob(workerId: string, types: string[], leaseSeconds: number): Promise<ClaimedJob | null> {
    const rows = await guard(
      withWorker(this.database, null, async (tx) => {
        const typeList = sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        );
        return (await tx.execute(
          sql`select * from app.claim_next_job(${workerId}, array[${typeList}]::text[], ${leaseSeconds}::int)`,
        )) as unknown as ClaimRow[];
      }),
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.job_id,
      companyId: r.job_company_id,
      type: r.job_type,
      payload: typeof r.job_payload === "string" ? JSON.parse(r.job_payload) : r.job_payload,
      attempts: Number(r.job_attempts),
      maxAttempts: Number(r.job_max_attempts),
      correlationId: r.job_correlation_id,
      exhausted: r.job_exhausted === true,
    };
  }

  asCompany<T>(companyId: string, fn: (scope: WorkerScope) => Promise<T>): Promise<T> {
    return guard(withWorker(this.database, companyId, (tx) => fn(workerScope(tx, companyId))));
  }
}
