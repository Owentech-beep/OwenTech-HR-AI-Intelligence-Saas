import { randomUUID } from "node:crypto";
import { prepareAuditEvent } from "../../src/audit/audit";
import { IngestionError } from "../../src/knowledge/ingestion/errors";
import type { DocumentStorage } from "../../src/knowledge/storage";
import { mapKnowledgeDbError } from "../../src/knowledge/pg-store";
import type {
  ChunkHit,
  ChunkInput,
  ChunkSearch,
  ClaimedJob,
  DocumentRecord,
  KnowledgeScope,
  KnowledgeStore,
  WorkerScope,
  WorkerStore,
} from "../../src/knowledge/types";
import type { TenantContext } from "../../src/tenancy/types";
import type { AuditRow } from "./fake-store";
import { cosine, words } from "./fake-embedder";
import { TEST_PRICES } from "./fake-assistant";
import type { ModelPrice } from "../../src/ai/pricing";
import type { UsageEventInput } from "../../src/assistant/types";

/**
 * In-memory knowledge store, worker store and storage for route/worker tests. Mirrors what matters for
 * authorisation and correctness: every method filters by the scope's company, the role-specific status rules
 * of the database trigger (migration 0011) are enforced, and a thrown error rolls the "transaction" back.
 */
type Doc = Omit<DocumentRecord, "chunkCount"> & { companyId: string };
interface Chunk extends ChunkInput {
  id: string;
  companyId: string;
  documentId: string;
  embedding: number[] | null;
  embeddingModel: string | null;
}
interface Job {
  id: string;
  companyId: string;
  type: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: "queued" | "running" | "succeeded" | "failed" | "dead" | "cancelled";
  attempts: number;
  maxAttempts: number;
  runAfter: Date;
  lockedUntil: Date | null;
  lockedBy: string | null;
  lastErrorCode: string | null;
  correlationId: string | null;
}
interface State {
  docs: Doc[];
  chunks: Chunk[];
  jobs: Job[];
  audit: AuditRow[];
}

const API_TRANSITIONS: Record<string, string[]> = { uploading: ["queued", "failed"] };
const WORKER_TRANSITIONS: Record<string, string[]> = {
  queued: ["processing", "failed"],
  processing: ["active", "failed", "queued"],
  active: ["archived"],
};

function checkTransition(role: "api" | "worker", from: string, to: string | undefined) {
  if (to === undefined || to === from) return;
  if (from === "archived") throw Object.assign(new Error("archived"), { code: "OTKD2" });
  if (role === "api" && to === "archived") return;
  const allowed = (role === "api" ? API_TRANSITIONS : WORKER_TRANSITIONS)[from] ?? [];
  if (!allowed.includes(to))
    throw Object.assign(new Error(`bad transition ${from}→${to}`), { code: "OTKD2" });
}

export class FakeKnowledgeWorld {
  state: State = { docs: [], chunks: [], jobs: [], audit: [] };
  /** M7: price rows the worker meters document embeddings with, and what it recorded. */
  prices: ModelPrice[] = [...TEST_PRICES];
  usageEvents: (UsageEventInput & { companyId: string })[] = [];
  /** Companies whose jobs wait (stand-in for suspended companies in app.claim_next_job). */
  suspendedCompanies = new Set<string>();
  clock: () => Date = () => new Date();

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (err) {
      this.state = snapshot;
      throw mapKnowledgeDbError(err); // same SQLSTATE → API error mapping as the Postgres store
    }
  }

  private record(d: Doc): DocumentRecord {
    const { companyId: _c, ...rest } = d;
    return structuredClone({
      ...rest,
      chunkCount: this.state.chunks.filter((c) => c.companyId === d.companyId && c.documentId === d.id)
        .length,
    });
  }

  private find(companyId: string, id: string) {
    return this.state.docs.find((d) => d.companyId === companyId && d.id === id);
  }

  private patchDoc(role: "api" | "worker", companyId: string, id: string, patch: Partial<Doc>) {
    const doc = this.find(companyId, id);
    if (!doc) return null;
    checkTransition(role, doc.status, patch.status);
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (doc as Record<string, unknown>)[k] = v;
    doc.updatedAt = this.clock();
    if (
      patch.status === "active" &&
      this.state.docs.some(
        (o) => o !== doc && o.companyId === companyId && o.groupId === doc.groupId && o.status === "active",
      )
    ) {
      throw Object.assign(new Error("one active per group"), { code: "23505" });
    }
    return this.record(doc);
  }

  knowledgeStore(): KnowledgeStore {
    return {
      asTenant: <T>(ctx: TenantContext, fn: (scope: KnowledgeScope) => Promise<T>) =>
        this.tx(() => fn(this.knowledgeScope(ctx))),
    };
  }

  private knowledgeScope(ctx: TenantContext): KnowledgeScope {
    const cid = ctx.companyId;
    const own = () => this.state.docs.filter((d) => d.companyId === cid);
    return {
      ctx,
      listDocuments: async ({ includeArchived }) =>
        own()
          .filter((d) => includeArchived || d.status !== "archived")
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          .map((d) => this.record(d)),
      getDocument: async (id) => {
        const d = this.find(cid, id);
        return d ? this.record(d) : null;
      },
      lockGroup: async (groupId) =>
        own()
          .filter((d) => d.groupId === groupId)
          .sort((a, b) => a.version - b.version)
          .map((d) => this.record(d)),
      insertDocument: async (n) => {
        if (!n.storagePath.startsWith(`${cid}/${n.id}/`))
          throw Object.assign(new Error("path"), { code: "23514" });
        if (own().some((d) => d.groupId === n.groupId && d.version === n.version)) {
          throw Object.assign(new Error("dup"), { code: "23505" });
        }
        const at = this.clock();
        const doc: Doc = {
          ...n,
          companyId: cid,
          status: "uploading",
          sha256: null,
          pageCount: null,
          failureCode: null,
          failureReason: null,
          uploadedBy: ctx.userId,
          archivedAt: null,
          createdAt: at,
          updatedAt: at,
        };
        this.state.docs.push(doc);
        return this.record(doc);
      },
      updateDocument: async (id, patch) => this.patchDoc("api", cid, id, patch as Partial<Doc>),
      deleteChunks: async (ids) => {
        const before = this.state.chunks.length;
        this.state.chunks = this.state.chunks.filter(
          (c) => !(c.companyId === cid && ids.includes(c.documentId)),
        );
        return before - this.state.chunks.length;
      },
      enqueueJob: async (job) => {
        if (this.state.jobs.some((j) => j.companyId === cid && j.idempotencyKey === job.idempotencyKey))
          return false;
        this.state.jobs.push({
          id: randomUUID(),
          companyId: cid,
          type: job.type,
          idempotencyKey: job.idempotencyKey,
          payload: job.payload,
          status: "queued",
          attempts: 0,
          maxAttempts: 3,
          runAfter: this.clock(),
          lockedUntil: null,
          lockedBy: null,
          lastErrorCode: null,
          correlationId: job.correlationId,
        });
        return true;
      },
      cancelQueuedJobs: async (keys) => {
        let n = 0;
        for (const j of this.state.jobs) {
          if (j.companyId === cid && j.status === "queued" && keys.includes(j.idempotencyKey)) {
            j.status = "cancelled";
            n++;
          }
        }
        return n;
      },
      recordAudit: async (event) => {
        this.state.audit.push({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
      },
      searchChunks: async (search) => this.search(cid, search),
    };
  }

  /** Mirrors the SQL in pg-store searchChunks: same filters, fusion and threshold. */
  private search(cid: string, q: ChunkSearch): ChunkHit[] {
    const docs = new Map(
      this.state.docs
        .filter(
          (d) =>
            d.companyId === cid &&
            d.status === "active" &&
            (!d.effectiveFrom || d.effectiveFrom <= q.today) &&
            (!d.effectiveTo || d.effectiveTo >= q.today) &&
            (q.category === null || d.category === q.category),
        )
        .map((d) => [d.id, d]),
    );
    const pool = this.state.chunks.filter((c) => c.companyId === cid && docs.has(c.documentId));
    const qWords = new Set(words(q.text));
    const sim = new Map(pool.filter((c) => c.embedding).map((c) => [c.id, cosine(c.embedding!, q.vector)]));
    const vecRank = [...sim.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, q.candidates)
      .map(([id]) => id);
    const overlap = (c: Chunk) =>
      words(`${c.sectionTitle ?? ""} ${c.text}`).filter((w) => qWords.has(w)).length;
    const kwRank = pool
      .filter((c) => overlap(c) > 0)
      .sort((a, b) => overlap(b) - overlap(a) || a.id.localeCompare(b.id))
      .slice(0, q.candidates)
      .map((c) => c.id);
    const ids = new Set([...vecRank, ...kwRank]);
    return pool
      .filter((c) => ids.has(c.id) && c.embedding)
      .map((c) => {
        const vr = vecRank.indexOf(c.id);
        const kr = kwRank.indexOf(c.id);
        const doc = docs.get(c.documentId)!;
        return {
          chunkId: c.id,
          documentId: c.documentId,
          documentTitle: doc.title,
          category: doc.category,
          version: doc.version,
          chunkIndex: c.index,
          pageNumber: c.pageNumber,
          sectionTitle: c.sectionTitle,
          text: c.text,
          similarity: sim.get(c.id)!,
          keywordMatch: kr >= 0,
          score: (vr >= 0 ? 1 / (61 + vr) : 0) + (kr >= 0 ? 1 / (61 + kr) : 0),
        };
      })
      .filter((h) => h.similarity >= q.minSimilarity)
      .sort((a, b) => b.score - a.score || b.similarity - a.similarity || a.chunkId.localeCompare(b.chunkId))
      .slice(0, q.limit);
  }

  workerStore(): WorkerStore {
    return {
      claimNextJob: async (workerId, types, leaseSeconds) =>
        this.tx(async () => {
          const t = this.clock();
          const job = this.state.jobs
            .filter(
              (j) =>
                types.includes(j.type) &&
                !this.suspendedCompanies.has(j.companyId) &&
                ((j.status === "queued" && j.runAfter <= t) ||
                  (j.status === "running" && j.lockedUntil !== null && j.lockedUntil < t)),
            )
            .sort((a, b) => a.runAfter.getTime() - b.runAfter.getTime())[0];
          if (!job) return null;
          const exhausted = job.attempts >= job.maxAttempts;
          job.status = "running";
          if (!exhausted) job.attempts += 1;
          job.lockedUntil = new Date(t.getTime() + leaseSeconds * 1000);
          job.lockedBy = workerId;
          const claimed: ClaimedJob = {
            id: job.id,
            companyId: job.companyId,
            type: job.type,
            payload: structuredClone(job.payload),
            attempts: job.attempts,
            maxAttempts: job.maxAttempts,
            correlationId: job.correlationId,
            exhausted,
          };
          return claimed;
        }),
      asCompany: <T>(companyId: string, fn: (scope: WorkerScope) => Promise<T>) =>
        this.tx(() => fn(this.workerScope(companyId))),
    };
  }

  private workerScope(companyId: string): WorkerScope {
    return {
      companyId,
      getDocument: async (id) => {
        const d = this.find(companyId, id);
        return d ? this.record(d) : null;
      },
      lockActiveInGroup: async (groupId, exceptId) =>
        this.state.docs
          .filter(
            (d) =>
              d.companyId === companyId &&
              d.groupId === groupId &&
              d.status === "active" &&
              d.id !== exceptId,
          )
          .map((d) => this.record(d)),
      updateDocument: async (id, patch) => this.patchDoc("worker", companyId, id, patch as Partial<Doc>),
      deleteChunks: async (documentId) => {
        const before = this.state.chunks.length;
        this.state.chunks = this.state.chunks.filter(
          (c) => !(c.companyId === companyId && c.documentId === documentId),
        );
        return before - this.state.chunks.length;
      },
      insertChunks: async (documentId, chunks, model) => {
        if (!this.find(companyId, documentId)) throw Object.assign(new Error("fk"), { code: "23503" });
        for (const c of chunks) {
          if (this.state.chunks.some((x) => x.documentId === documentId && x.index === c.index)) {
            throw Object.assign(new Error("dup chunk"), { code: "23505" });
          }
          const { embedding, ...rest } = c;
          this.state.chunks.push({
            ...rest,
            id: randomUUID(),
            companyId,
            documentId,
            embedding: [...embedding],
            embeddingModel: model,
          });
        }
      },
      listChunksToEmbed: async (documentId, model) =>
        this.state.chunks
          .filter(
            (c) =>
              c.companyId === companyId &&
              c.documentId === documentId &&
              (c.embedding === null || c.embeddingModel !== model),
          )
          .sort((a, b) => a.index - b.index)
          .map((c) => ({ id: c.id, text: c.text })),
      setChunkEmbeddings: async (documentId, items, model) => {
        let n = 0;
        for (const it of items) {
          const c = this.state.chunks.find(
            (x) => x.companyId === companyId && x.documentId === documentId && x.id === it.id,
          );
          if (!c) continue;
          c.embedding = [...it.embedding];
          c.embeddingModel = model;
          n++;
        }
        return n;
      },
      finishJob: async (jobId, workerId, outcome) => {
        const job = this.state.jobs.find(
          (j) =>
            j.companyId === companyId && j.id === jobId && j.status === "running" && j.lockedBy === workerId,
        );
        if (!job) return false;
        job.status = outcome.status;
        job.lockedBy = null;
        job.lockedUntil = null;
        job.lastErrorCode = outcome.errorCode ?? null;
        if (outcome.status === "queued") job.runAfter = outcome.runAfter;
        return true;
      },
      recordAudit: async (event) => {
        this.state.audit.push({ ...prepareAuditEvent(event), companyId, actorUserId: null });
      },
      // Mirrors app.member_emails(): active members of THIS company only.
      memberEmails: async (userIds) =>
        userIds.flatMap((userId) => {
          const email = this.activeMembers.get(companyId)?.get(userId);
          return email ? [{ userId, email }] : [];
        }),
      // M7: document embeddings are metered (worker only, no user).
      listActivePrices: async (provider) => this.prices.filter((p) => p.provider === provider),
      recordUsage: async (e) => {
        if (
          this.usageEvents.some((u) => u.companyId === companyId && u.idempotencyKey === e.idempotencyKey)
        ) {
          throw Object.assign(new Error("db 23505"), { code: "23505" });
        }
        this.usageEvents.push({ ...e, companyId });
      },
    };
  }

  // ── Test helpers ──
  doc(id: string) {
    return this.state.docs.find((d) => d.id === id);
  }
  chunksOf(id: string) {
    return this.state.chunks.filter((c) => c.documentId === id);
  }
  /** Seeds an active document with chunks (embedded with `embed`, or left without vectors). */
  seedActiveDocument(
    companyId: string,
    opts: {
      title?: string;
      category?: Doc["category"];
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      status?: Doc["status"];
      chunks: { text: string; sectionTitle?: string | null; pageNumber?: number | null }[];
      embed?: (text: string) => number[];
      model?: string;
    },
  ): string {
    const id = randomUUID();
    const at = this.clock();
    this.state.docs.push({
      id,
      groupId: id,
      companyId,
      title: opts.title ?? "Seeded policy",
      category: opts.category ?? "leave_policy",
      version: 1,
      status: opts.status ?? "active",
      storagePath: `${companyId}/${id}/v1/${"0".repeat(32)}.pdf`,
      mimeType: "application/pdf",
      originalFileName: "seeded.pdf",
      fileSizeBytes: 1000,
      sha256: null,
      pageCount: 1,
      failureCode: null,
      failureReason: null,
      effectiveFrom: opts.effectiveFrom ?? null,
      effectiveTo: opts.effectiveTo ?? null,
      uploadedBy: null,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    opts.chunks.forEach((c, index) =>
      this.state.chunks.push({
        id: randomUUID(),
        companyId,
        documentId: id,
        index,
        text: c.text,
        tokenCount: Math.ceil(c.text.length / 4),
        pageNumber: c.pageNumber ?? 1,
        sectionTitle: c.sectionTitle ?? null,
        embedding: opts.embed ? opts.embed(c.text) : null,
        embeddingModel: opts.embed ? (opts.model ?? "fake-embed-1") : null,
      }),
    );
    return id;
  }
  /** Queues a job directly (e.g. the migration-0013 backfill). */
  /** Active members' emails per company (what app.member_emails can see). companyId → userId → email. */
  activeMembers = new Map<string, Map<string, string>>();
  addActiveMember(companyId: string, userId: string, email: string) {
    if (!this.activeMembers.has(companyId)) this.activeMembers.set(companyId, new Map());
    this.activeMembers.get(companyId)!.set(userId, email);
  }
  /** Inserts a job like the API's `on conflict (company_id, idempotency_key) do nothing`. */
  enqueue(
    companyId: string,
    job: {
      type: string;
      idempotencyKey: string;
      payload: Record<string, unknown>;
      correlationId: string | null;
    },
  ): boolean {
    if (this.state.jobs.some((j) => j.companyId === companyId && j.idempotencyKey === job.idempotencyKey))
      return false;
    this.state.jobs.push({
      id: randomUUID(),
      companyId,
      type: job.type,
      idempotencyKey: job.idempotencyKey,
      payload: structuredClone(job.payload),
      status: "queued",
      attempts: 0,
      maxAttempts: 3,
      runAfter: this.clock(),
      lockedUntil: null,
      lockedBy: null,
      lastErrorCode: null,
      correlationId: job.correlationId,
    });
    return true;
  }
  queueJob(companyId: string, type: string, documentId: string, key = `${type}:${documentId}`) {
    const id = randomUUID();
    this.state.jobs.push({
      id,
      companyId,
      type,
      idempotencyKey: key,
      payload: { documentId },
      status: "queued",
      attempts: 0,
      maxAttempts: 3,
      runAfter: this.clock(),
      lockedUntil: null,
      lockedBy: null,
      lastErrorCode: null,
      correlationId: null,
    });
    return id;
  }
  jobFor(documentId: string) {
    return this.state.jobs.find((j) => j.payload.documentId === documentId);
  }
}

/** In-memory private bucket. `put` simulates the browser's signed upload. */
export class FakeDocumentStorage implements DocumentStorage {
  readonly bucket = "hr-knowledge-private";
  objects = new Map<string, Buffer>();
  signed: string[] = [];
  failSigning = false;
  failStat = false;
  /** Number of upcoming downloads that fail with a transient storage error. */
  transientDownloadFailures = 0;

  async createSignedUpload(path: string) {
    if (this.failSigning) throw new Error("storage down");
    this.signed.push(path);
    return {
      signedUrl: `https://storage.test/upload/${path}?token=t`,
      token: `token-${this.signed.length}`,
      path,
    };
  }
  async stat(path: string) {
    if (this.failStat) throw new Error("storage down");
    const o = this.objects.get(path);
    return o ? { size: o.length, contentType: null } : null;
  }
  async download(path: string, maxBytes: number) {
    if (this.transientDownloadFailures > 0) {
      this.transientDownloadFailures--;
      throw new IngestionError("storage_unavailable", false);
    }
    const o = this.objects.get(path);
    if (!o) throw new IngestionError("upload_missing");
    if (o.length > maxBytes) throw new IngestionError("file_too_large");
    return o;
  }
  put(path: string, content: Buffer) {
    // Only paths the API signed can be uploaded to (as with Supabase signed upload URLs).
    if (!this.signed.includes(path)) throw new Error(`no signed upload for ${path}`);
    this.objects.set(path, content);
  }
}
