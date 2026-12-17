import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import type { IncidentRecorder } from "../incidents/recorder";
import type { Logger } from "../lib/logger";
import { IngestionError, failureMessage, type IngestionFailureCode } from "../knowledge/ingestion/errors";
import {
  processDocument,
  type IngestionLimits,
  type ProcessedDocument,
} from "../knowledge/ingestion/extract";
import type { DocumentStorage } from "../knowledge/storage";
import {
  EMBED_JOB_TYPE,
  INGEST_JOB_TYPE,
  type ClaimedJob,
  type EmbeddedChunk,
  type WorkerScope,
  type WorkerStore,
} from "../knowledge/types";
import { costOf } from "../ai/pricing";
import { EmbeddingError, type EmbeddingProvider } from "../ai/embeddings";
import type { KnowledgeMimeType } from "@owentech/shared";
import { EmailError, unconfiguredEmailSender, type EmailSender } from "../notifications/email";
import { NOTIFY_EMAIL_JOB_TYPE, emailJobPayloadSchema, renderEmail } from "../requests/notifications";

/**
 * Background worker (ADR-007, Technical Spec §13). One job at a time per process:
 *   1. claim (lease + attempt counted) — app.claim_next_job(), the only cross-tenant step;
 *   2. mark the document `processing` (short transaction, the job's company context);
 *   3. download + validate + extract + chunk OUTSIDE any transaction, with a timeout, then embed every chunk
 *      (M4; the embedding provider receives chunk text only);
 *   4. one transaction: re-check the document, supersede the previous active version (archive + delete its
 *      chunks), store the new chunks WITH their embeddings, mark `active`, finish the job — only if this
 *      worker still holds the lease, otherwise everything rolls back.
 * `document.embed` jobs (M4 backfill / model change) embed an active document's existing chunks in place.
 * Permanent problems fail the document with a fixed admin-readable reason; transient ones retry with backoff
 * (30 s, 2 min, 8 min…) until max_attempts, then the job is dead-lettered and the document failed.
 * Logs carry ids, codes and counts only — never document text, titles or file names.
 */

export interface WorkerConfig {
  pollIntervalMs: number;
  leaseSeconds: number;
  ingestTimeoutMs: number;
  limits: IngestionLimits;
}

export interface WorkerDeps {
  store: WorkerStore;
  storage: DocumentStorage;
  embedder: EmbeddingProvider;
  logger: Logger;
  config: WorkerConfig;
  workerId?: string;
  now?: () => Date;
  /**
   * M6: sends notify.email jobs. Without it (or with the unconfigured sender) those jobs finish as
   * cancelled / email_not_configured.
   */
  email?: { sender: EmailSender; appUrl: string };
  /** M8: dead-lettered jobs and failing documents alert OwenTech. */
  incidents?: IncidentRecorder;
  /** Test seam: replace the CPU pipeline. */
  process?: (buf: Buffer, mime: KnowledgeMimeType, limits: IngestionLimits) => Promise<ProcessedDocument>;
}

export type JobOutcome =
  "activated" | "embedded" | "sent" | "failed" | "retry_scheduled" | "dead" | "skipped" | "lease_lost";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class LeaseLostError extends Error {}
class TimeoutError extends Error {}

export function backoffMs(attempt: number): number {
  return 30_000 * 4 ** Math.max(0, attempt - 1);
}

/**
 * Runs `start` with a deadline. At the deadline the returned promise rejects with TimeoutError AND the signal
 * passed to `start` is aborted, so work that honours it (PDF parsing) actually stops instead of running on.
 */
function withTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError());
    }, ms);
  });
  return Promise.race([start(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

/** Embedding failures become ingestion failures: retried unless the provider says retrying can't help. */
function asIngestionError(err: unknown): unknown {
  if (err instanceof EmbeddingError) return new IngestionError("embedding_unavailable", !err.retryable);
  if (err instanceof TimeoutError) return new IngestionError("embedding_unavailable", false);
  return err;
}

export function defaultWorkerId(): string {
  return `${hostname().slice(0, 40)}-${process.pid}-${randomBytes(4).toString("hex")}`;
}

export function createWorker(deps: WorkerDeps) {
  const { store, storage, embedder, logger, config } = deps;
  const workerId = deps.workerId ?? defaultWorkerId();
  const now = deps.now ?? (() => new Date());
  const run = deps.process ?? processDocument;

  async function failDocument(
    job: ClaimedJob,
    documentId: string,
    code: IngestionFailureCode,
    jobStatus: "failed" | "dead",
  ): Promise<JobOutcome> {
    return store.asCompany<JobOutcome>(job.companyId, async (s) => {
      const doc = await s.getDocument(documentId, { lock: true });
      if (!doc || (doc.status !== "queued" && doc.status !== "processing")) {
        if (!(await s.finishJob(job.id, workerId, { status: "cancelled" }))) throw new LeaseLostError();
        return "skipped";
      }
      await s.updateDocument(documentId, {
        status: "failed",
        failureCode: code,
        failureReason: failureMessage(code),
      });
      await s.recordAudit({
        action: "document.ingest_failed",
        targetType: "knowledge_document",
        targetId: documentId,
        metadata: { version: doc.version, failureCode: code, attempts: job.attempts },
        requestId: job.correlationId,
      });
      if (!(await s.finishJob(job.id, workerId, { status: jobStatus, errorCode: code }))) {
        throw new LeaseLostError();
      }
      return jobStatus === "dead" ? "dead" : "failed";
    });
  }

  /**
   * M7: costs a document embedding for OwenTech's reports (it doesn't count toward the customer's allowance).
   * Runs inside the job's success transaction, keyed by the job id, so a job is metered at most once.
   */
  async function meterDocumentEmbedding(
    s: WorkerScope,
    job: ClaimedJob,
    embedded: { model: string; totalTokens: number },
  ) {
    const tokens = Math.max(0, Math.round(embedded.totalTokens));
    if (tokens === 0) return;
    const price = (await s.listActivePrices("voyage")).find((p) => p.modelId === embedded.model);
    if (!price) {
      logger.error(
        { model: embedded.model },
        "no price row for the embedding model: document embedding not metered",
      );
      return;
    }
    const cost = costOf(price, { inputTokens: tokens });
    await s.recordUsage({
      eventType: "document_embedding",
      provider: "voyage",
      modelId: embedded.model,
      priceId: price.id,
      inputTokens: tokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: cost.usd,
      costZar: cost.zar,
      latencyMs: null,
      outcome: "ok",
      idempotencyKey: `doc-embed:${job.id}`,
    });
  }

  async function runIngest(job: ClaimedJob): Promise<JobOutcome> {
    const documentId = typeof job.payload.documentId === "string" ? job.payload.documentId : "";
    if (!UUID.test(documentId)) {
      await store.asCompany(job.companyId, (s) =>
        s.finishJob(job.id, workerId, { status: "failed", errorCode: "invalid_payload" }),
      );
      return "failed";
    }
    if (job.exhausted) return failDocument(job, documentId, "retries_exhausted", "dead");

    const doc = await store.asCompany(job.companyId, async (s) => {
      const d = await s.getDocument(documentId, { lock: true });
      if (!d || (d.status !== "queued" && d.status !== "processing")) {
        // Archived or already handled: nothing to do.
        if (!(await s.finishJob(job.id, workerId, { status: "cancelled" }))) throw new LeaseLostError();
        return null;
      }
      if (d.status === "queued") await s.updateDocument(d.id, { status: "processing" });
      return d;
    });
    if (!doc) return "skipped";

    try {
      const buf = await storage.download(doc.storagePath, config.limits.maxBytes);
      const result = await withTimeout(
        (signal) => run(buf, doc.mimeType, { ...config.limits, signal }),
        config.ingestTimeoutMs,
      );
      const embedded = await withTimeout(
        () => embedder.embedDocuments(result.chunks.map((c) => c.text)),
        config.ingestTimeoutMs,
      ).catch((err: unknown) => {
        throw asIngestionError(err);
      });
      if (embedded.vectors.length !== result.chunks.length) {
        throw new IngestionError("embedding_unavailable", true);
      }
      const chunks: EmbeddedChunk[] = result.chunks.map((c, i) => ({
        ...c,
        embedding: embedded.vectors[i]!,
      }));

      return await store.asCompany<JobOutcome>(job.companyId, async (s) => {
        const current = await s.getDocument(documentId, { lock: true });
        if (!current || current.status !== "processing") {
          // Archived (or replaced) while we were working: discard the result.
          if (!(await s.finishJob(job.id, workerId, { status: "cancelled" }))) throw new LeaseLostError();
          return "skipped";
        }
        const previous = await s.lockActiveInGroup(current.groupId, current.id);
        for (const p of previous) {
          await s.deleteChunks(p.id);
          await s.updateDocument(p.id, { status: "archived", archivedAt: now() });
        }
        await s.deleteChunks(current.id); // a retried job never duplicates chunks
        await s.insertChunks(current.id, chunks, embedded.model);
        await meterDocumentEmbedding(s, job, embedded);
        await s.updateDocument(current.id, {
          status: "active",
          sha256: result.sha256,
          pageCount: result.pageCount,
          failureCode: null,
          failureReason: null,
        });
        if (!(await s.finishJob(job.id, workerId, { status: "succeeded" }))) throw new LeaseLostError();
        await s.recordAudit({
          action: "document.activated",
          targetType: "knowledge_document",
          targetId: current.id,
          metadata: {
            version: current.version,
            chunkCount: result.chunks.length,
            pageCount: result.pageCount ?? 0,
            ...(previous[0] ? { supersededDocumentId: previous[0].id } : {}),
            embeddingModel: embedded.model,
            embeddingUsage: embedded.totalTokens,
          },
          requestId: job.correlationId,
        });
        return "activated";
      });
    } catch (err) {
      if (err instanceof LeaseLostError) throw err;
      const ingestion =
        err instanceof IngestionError
          ? err
          : err instanceof TimeoutError
            ? new IngestionError("timeout")
            : null;
      if (ingestion?.permanent) return failDocument(job, documentId, ingestion.code, "failed");

      const errorCode = ingestion?.code ?? "internal";
      if (!ingestion) logger.error({ jobId: job.id, err }, "ingestion job error");
      if (ingestion?.code === "embedding_unavailable") {
        logger.warn({ jobId: job.id, attempt: job.attempts }, "embedding provider unavailable");
      }
      if (job.attempts >= job.maxAttempts) {
        // Say what actually kept failing when it was the embedding provider; otherwise the generic reason.
        const final =
          ingestion?.code === "embedding_unavailable" ? "embedding_unavailable" : "retries_exhausted";
        return failDocument(job, documentId, final, "dead");
      }
      return store.asCompany<JobOutcome>(job.companyId, async (s) => {
        const d = await s.getDocument(documentId, { lock: true });
        if (d?.status === "processing") await s.updateDocument(documentId, { status: "queued" });
        const runAfter = new Date(now().getTime() + backoffMs(job.attempts));
        if (!(await s.finishJob(job.id, workerId, { status: "queued", runAfter, errorCode }))) {
          throw new LeaseLostError();
        }
        return "retry_scheduled";
      });
    }
  }

  /**
   * Embeds an ACTIVE document's chunks that lack an embedding from the current model (M4 backfill). The
   * document stays active throughout; if it is archived or replaced meanwhile, the job is cancelled.
   * Failures retry with the job backoff and finally dead-letter the job without touching the document
   * (its passages simply stay out of search until it is re-embedded or re-uploaded).
   */
  async function runEmbed(job: ClaimedJob): Promise<JobOutcome> {
    const documentId = typeof job.payload.documentId === "string" ? job.payload.documentId : "";
    const finishOnly = (status: "failed" | "dead" | "cancelled" | "succeeded", errorCode?: string) =>
      store.asCompany(job.companyId, async (s) => {
        if (!(await s.finishJob(job.id, workerId, { status, errorCode: errorCode ?? null }))) {
          throw new LeaseLostError();
        }
      });
    if (!UUID.test(documentId)) {
      await finishOnly("failed", "invalid_payload");
      return "failed";
    }
    if (job.exhausted) {
      await finishOnly("dead", "retries_exhausted");
      return "dead";
    }

    const pending = await store.asCompany(job.companyId, async (s) => {
      const d = await s.getDocument(documentId);
      if (!d || d.status !== "active") return null;
      return s.listChunksToEmbed(documentId, embedder.model);
    });
    if (!pending) {
      await finishOnly("cancelled");
      return "skipped";
    }

    try {
      const embedded = pending.length
        ? await withTimeout(() => embedder.embedDocuments(pending.map((c) => c.text)), config.ingestTimeoutMs)
        : { vectors: [], totalTokens: 0, model: embedder.model };
      if (embedded.vectors.length !== pending.length) throw new EmbeddingError("bad_response", true);
      return await store.asCompany<JobOutcome>(job.companyId, async (s) => {
        const d = await s.getDocument(documentId, { lock: true });
        if (!d || d.status !== "active") {
          if (!(await s.finishJob(job.id, workerId, { status: "cancelled" }))) throw new LeaseLostError();
          return "skipped";
        }
        const updated = await s.setChunkEmbeddings(
          documentId,
          pending.map((c, i) => ({ id: c.id, embedding: embedded.vectors[i]! })),
          embedded.model,
        );
        await meterDocumentEmbedding(s, job, embedded);
        if (!(await s.finishJob(job.id, workerId, { status: "succeeded" }))) throw new LeaseLostError();
        await s.recordAudit({
          action: "document.embedded",
          targetType: "knowledge_document",
          targetId: documentId,
          metadata: {
            version: d.version,
            chunkCount: updated,
            embeddingModel: embedded.model,
            embeddingUsage: embedded.totalTokens,
          },
          requestId: job.correlationId,
        });
        return "embedded";
      });
    } catch (err) {
      if (err instanceof LeaseLostError) throw err;
      const retryable = !(err instanceof EmbeddingError) || err.retryable;
      if (!(err instanceof EmbeddingError)) logger.error({ jobId: job.id, err }, "embed job error");
      else logger.warn({ jobId: job.id, attempt: job.attempts, code: err.code }, "embedding failed");
      if (!retryable || job.attempts >= job.maxAttempts) {
        await finishOnly(retryable ? "dead" : "failed", "embedding_unavailable");
        return retryable ? "dead" : "failed";
      }
      return store.asCompany<JobOutcome>(job.companyId, async (s) => {
        const runAfter = new Date(now().getTime() + backoffMs(job.attempts));
        if (
          !(await s.finishJob(job.id, workerId, {
            status: "queued",
            runAfter,
            errorCode: "embedding_unavailable",
          }))
        ) {
          throw new LeaseLostError();
        }
        return "retry_scheduled";
      });
    }
  }

  /**
   * M6: one email per recipient for an HR request event. The payload holds ids, a number, a category and a
   * status only; addresses come from app.member_emails() (active members of the job's company) and are never
   * logged. Resend's Idempotency-Key (job id + user id) means a retried job doesn't send twice.
   */
  async function runNotify(job: ClaimedJob): Promise<JobOutcome> {
    const finish = (
      outcome:
        | { status: "succeeded" | "failed" | "dead" | "cancelled"; errorCode?: string | null }
        | { status: "queued"; runAfter: Date; errorCode: string },
    ) =>
      store.asCompany(job.companyId, async (s) => {
        if (!(await s.finishJob(job.id, workerId, outcome))) throw new LeaseLostError();
      });
    const parsed = emailJobPayloadSchema.safeParse(job.payload);
    if (!parsed.success) {
      await finish({ status: "failed", errorCode: "invalid_payload" });
      return "failed";
    }
    if (job.exhausted) {
      await finish({ status: "dead", errorCode: "retries_exhausted" });
      return "dead";
    }
    const sender = deps.email?.sender ?? unconfiguredEmailSender;
    if (!sender.configured || !deps.email) {
      await finish({ status: "cancelled", errorCode: "email_not_configured" });
      return "skipped";
    }
    const p = parsed.data;
    const recipients = await store.asCompany(job.companyId, (s) => s.memberEmails(p.recipients));
    if (recipients.length === 0) {
      await finish({ status: "cancelled", errorCode: "no_recipients" });
      return "skipped";
    }
    const email = renderEmail(p, deps.email.appUrl);
    try {
      for (const r of recipients) {
        await sender.send({ to: r.email, ...email, idempotencyKey: `${job.id}:${r.userId}` });
      }
      await finish({ status: "succeeded" });
      return "sent";
    } catch (err) {
      if (err instanceof LeaseLostError) throw err;
      const e = err instanceof EmailError ? err : null;
      if (!e) logger.error({ jobId: job.id, err }, "notify job error");
      else
        logger.warn({ jobId: job.id, attempt: job.attempts, code: e.code, status: e.status }, "email failed");
      if (e && !e.retryable) {
        await finish({ status: "failed", errorCode: "email_rejected" });
        return "failed";
      }
      if (job.attempts >= job.maxAttempts) {
        await finish({ status: "dead", errorCode: "email_unavailable" });
        return "dead";
      }
      await finish({
        status: "queued",
        runAfter: new Date(now().getTime() + backoffMs(job.attempts)),
        errorCode: "email_unavailable",
      });
      return "retry_scheduled";
    }
  }

  /** M8: which job results OwenTech should hear about (thresholds live in the incident catalogue). */
  async function reportIncident(job: ClaimedJob, outcome: JobOutcome): Promise<void> {
    if (!deps.incidents) return;
    const correlationId = job.correlationId ?? undefined;
    if (outcome === "dead" && job.type === NOTIFY_EMAIL_JOB_TYPE) {
      await deps.incidents.record("email.delivery_dead", { correlationId });
    } else if (outcome === "dead") {
      await deps.incidents.record("ai.embedding_job_dead", { detailCode: job.type, correlationId });
    } else if (outcome === "failed" && job.type === INGEST_JOB_TYPE) {
      await deps.incidents.record("knowledge.ingest_failed", { correlationId });
    }
  }

  async function handle(job: ClaimedJob): Promise<JobOutcome> {
    const started = Date.now();
    let outcome: JobOutcome;
    try {
      outcome =
        job.type === INGEST_JOB_TYPE
          ? await runIngest(job)
          : job.type === EMBED_JOB_TYPE
            ? await runEmbed(job)
            : job.type === NOTIFY_EMAIL_JOB_TYPE
              ? await runNotify(job)
              : "skipped";
    } catch (err) {
      if (err instanceof LeaseLostError) {
        outcome = "lease_lost";
      } else {
        // Unexpected (e.g. database down mid-job): the lease expires and the job is retried by a later claim.
        logger.error({ jobId: job.id, err }, "job handler crashed; it will be retried after its lease");
        throw err;
      }
    }
    logger.info(
      {
        jobId: job.id,
        companyId: job.companyId,
        type: job.type,
        attempt: job.attempts,
        outcome,
        ms: Date.now() - started,
      },
      "job finished",
    );
    await reportIncident(job, outcome);
    return outcome;
  }

  /** Claims and runs at most one job. Returns null when the queue was empty. */
  async function tick(): Promise<JobOutcome | null> {
    const job = await store.claimNextJob(
      workerId,
      [INGEST_JOB_TYPE, EMBED_JOB_TYPE, NOTIFY_EMAIL_JOB_TYPE],
      config.leaseSeconds,
    );
    if (!job) return null;
    return handle(job);
  }

  let stopping = false;
  let wake: (() => void) | null = null;
  let loop: Promise<void> | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  return {
    workerId,
    tick,
    start() {
      if (loop) return;
      loop = (async () => {
        while (!stopping) {
          try {
            if ((await tick()) === null) await sleep(config.pollIntervalMs);
          } catch (err) {
            logger.error({ err }, "worker loop error");
            await sleep(config.pollIntervalMs);
          }
        }
      })();
    },
    /** Stops claiming new jobs and waits for the current one to finish. */
    async stop() {
      stopping = true;
      wake?.();
      await loop;
    },
  };
}
