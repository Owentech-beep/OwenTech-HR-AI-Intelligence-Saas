import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database, Executor } from "../db/client";
import { withTenant, withWorker } from "../db/scoped";
import { auditEvents, documentChunks, jobs, knowledgeDocuments } from "../db/schema";
import { prepareAuditEvent } from "../audit/audit";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import { toPgVector } from "../ai/embeddings";
import { insertUsageEvent, selectActivePrices } from "../usage/sql";
import type { TenantContext } from "../tenancy/types";
import type {
  ChunkHit,
  ChunkSearch,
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

    searchChunks: (search) => searchChunks(tx, cid, search),
  };
}

interface SearchRow extends Record<string, unknown> {
  chunk_id: string;
  document_id: string;
  title: string;
  category: DocumentRecord["category"];
  version: number;
  chunk_index: number;
  page_number: number | null;
  section_title: string | null;
  content_text: string;
  similarity: number | string;
  keyword_match: boolean;
  score: number | string;
}

/**
 * Hybrid retrieval in ONE statement (M4 plan §4). Tenant safety: every table reference is filtered by
 * `company_id = <ctx company>` in the WHERE clause, on top of RLS (the statement runs as app_api).
 *   docs  — this company's active documents that are in effect today (optional category);
 *   vec   — nearest chunks by cosine distance (exact scan within the company, no approximate index);
 *   kw    — chunks matching ANY query word (English stemming; section titles weigh more);
 *   fused — reciprocal rank fusion (k = 60), then the similarity threshold, then the limit.
 * The keyword query is built from Postgres' own lexemes with everything but letters/digits removed, so no
 * user input is ever parsed as tsquery syntax.
 */
async function searchChunks(tx: Executor, cid: string, search: ChunkSearch): Promise<ChunkHit[]> {
  const vec = toPgVector(search.vector);
  const rows = (await tx.execute(sql`
    with q as (
      select ${vec}::extensions.vector as v,
             to_tsquery('simple', array_to_string(array(
               select distinct x from (
                 select regexp_replace(l, '[^[:alnum:]]+', '', 'g') as x
                 from unnest(tsvector_to_array(to_tsvector('english'::regconfig, ${search.text}))) as l
               ) words where x <> ''
             ), ' | ')) as tsq
    ),
    docs as (
      select d.id, d.title, d.category, d.version
      from public.knowledge_documents d
      where d.company_id = ${cid}
        and d.status = 'active'
        and (d.effective_from is null or d.effective_from <= ${search.today}::date)
        and (d.effective_to is null or d.effective_to >= ${search.today}::date)
        and (${search.category}::text is null or d.category = ${search.category}::text)
    ),
    vec as (
      select c.id, row_number() over (order by c.embedding operator(extensions.<=>) q.v, c.id) as rnk
      from public.document_chunks c
      join docs on docs.id = c.document_id
      cross join q
      where c.company_id = ${cid} and c.embedding is not null
      order by c.embedding operator(extensions.<=>) q.v, c.id
      limit ${search.candidates}
    ),
    kw as (
      select c.id, row_number() over (order by ts_rank_cd(c.content_tsv, q.tsq) desc, c.id) as rnk
      from public.document_chunks c
      join docs on docs.id = c.document_id
      cross join q
      where c.company_id = ${cid} and c.content_tsv @@ q.tsq
      order by ts_rank_cd(c.content_tsv, q.tsq) desc, c.id
      limit ${search.candidates}
    ),
    fused as (
      select c.id as chunk_id, c.document_id, docs.title, docs.category, docs.version, c.chunk_index,
             c.page_number, c.section_title, c.content_text,
             1 - (c.embedding operator(extensions.<=>) q.v) as similarity,
             kw.id is not null as keyword_match,
             coalesce(1.0 / (60 + vec.rnk), 0) + coalesce(1.0 / (60 + kw.rnk), 0) as score
      from (select id from vec union select id from kw) ids
      join public.document_chunks c on c.id = ids.id and c.company_id = ${cid}
      join docs on docs.id = c.document_id
      cross join q
      left join vec on vec.id = c.id
      left join kw on kw.id = c.id
      where c.embedding is not null
    )
    select * from fused
    where similarity >= ${search.minSimilarity}
    order by score desc, similarity desc, chunk_id
    limit ${search.limit}`)) as unknown as SearchRow[];

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    documentTitle: r.title,
    category: r.category,
    version: Number(r.version),
    chunkIndex: Number(r.chunk_index),
    pageNumber: r.page_number === null ? null : Number(r.page_number),
    sectionTitle: r.section_title,
    text: r.content_text,
    similarity: Number(r.similarity),
    keywordMatch: r.keyword_match === true,
    score: Number(r.score),
  }));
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

    async insertChunks(documentId, chunks, model) {
      // Raw SQL: column-scoped INSERT grant (see insertDocument). Batches keep each statement well under
      // Postgres' parameter limit and its size reasonable (each vector is ~1024 numbers of text).
      for (let i = 0; i < chunks.length; i += 50) {
        const values = sql.join(
          chunks
            .slice(i, i + 50)
            .map(
              (c) =>
                sql`(${companyId}, ${documentId}, ${c.index}, ${c.text}, ${c.pageNumber}, ${c.sectionTitle}, ${c.tokenCount}, ${toPgVector(c.embedding)}::extensions.vector, ${model})`,
            ),
          sql`, `,
        );
        await tx.execute(sql`insert into public.document_chunks
          (company_id, document_id, chunk_index, content_text, page_number, section_title, token_count,
           embedding, embedding_model)
          values ${values}`);
      }
    },

    async listChunksToEmbed(documentId, model) {
      const rows = (await tx.execute(sql`select id, content_text from public.document_chunks
        where company_id = ${companyId} and document_id = ${documentId}
          and (embedding is null or embedding_model is distinct from ${model})
        order by chunk_index`)) as unknown as { id: string; content_text: string }[];
      return rows.map((r) => ({ id: r.id, text: r.content_text }));
    },

    async setChunkEmbeddings(documentId, items, model) {
      let updated = 0;
      for (let i = 0; i < items.length; i += 50) {
        const values = sql.join(
          items.slice(i, i + 50).map((it) => sql`(${it.id}::uuid, ${toPgVector(it.embedding)})`),
          sql`, `,
        );
        const rows = (await tx.execute(sql`update public.document_chunks c
          set embedding = v.e::extensions.vector, embedding_model = ${model}
          from (values ${values}) as v(id, e)
          where c.company_id = ${companyId} and c.document_id = ${documentId} and c.id = v.id
          returning c.id`)) as unknown as { id: string }[];
        updated += rows.length;
      }
      return updated;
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

    async memberEmails(userIds) {
      if (userIds.length === 0) return [];
      const ids = sql.join(
        userIds.map((id) => sql`${id}`),
        sql`, `,
      );
      const found = (await tx.execute(
        sql`select user_id, email from app.member_emails(array[${ids}]::uuid[])`,
      )) as unknown as { user_id: string; email: string }[];
      return found.map((r) => ({ userId: r.user_id, email: r.email }));
    },

    listActivePrices(provider) {
      return selectActivePrices(tx, provider, new Date());
    },

    recordUsage(event) {
      return insertUsageEvent(tx, companyId, null, event);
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
