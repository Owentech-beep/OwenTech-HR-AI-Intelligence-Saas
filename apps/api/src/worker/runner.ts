import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import type { Logger } from "../lib/logger";
import { IngestionError, failureMessage, type IngestionFailureCode } from "../knowledge/ingestion/errors";
import {
  processDocument,
  type IngestionLimits,
  type ProcessedDocument,
} from "../knowledge/ingestion/extract";
import type { DocumentStorage } from "../knowledge/storage";
import { INGEST_JOB_TYPE, type ClaimedJob, type WorkerStore } from "../knowledge/types";
import type { KnowledgeMimeType } from "@owentech/shared";

/**
 * Background worker (ADR-007, Technical Spec §13). One job at a time per process:
 *   1. claim (lease + attempt counted) — app.claim_next_job(), the only cross-tenant step;
 *   2. mark the document `processing` (short transaction, the job's company context);
 *   3. download + validate + extract + chunk OUTSIDE any transaction, with a timeout;
 *   4. one transaction: re-check the document, supersede the previous active version (archive + delete its
 *      chunks), store the new chunks, mark `active`, finish the job — only if this worker still holds the
 *      lease, otherwise everything rolls back.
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
  logger: Logger;
  config: WorkerConfig;
  workerId?: string;
  now?: () => Date;
  /** Test seam: replace the CPU pipeline. */
  process?: (buf: Buffer, mime: KnowledgeMimeType, limits: IngestionLimits) => Promise<ProcessedDocument>;
}

export type JobOutcome = "activated" | "failed" | "retry_scheduled" | "dead" | "skipped" | "lease_lost";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class LeaseLostError extends Error {}
class TimeoutError extends Error {}

export function backoffMs(attempt: number): number {
  return 30_000 * 4 ** Math.max(0, attempt - 1);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function defaultWorkerId(): string {
  return `${hostname().slice(0, 40)}-${process.pid}-${randomBytes(4).toString("hex")}`;
}

export function createWorker(deps: WorkerDeps) {
  const { store, storage, logger, config } = deps;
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
      const result = await withTimeout(run(buf, doc.mimeType, config.limits), config.ingestTimeoutMs);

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
        await s.insertChunks(current.id, result.chunks);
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
      if (job.attempts >= job.maxAttempts) return failDocument(job, documentId, "retries_exhausted", "dead");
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

  async function handle(job: ClaimedJob): Promise<JobOutcome> {
    const started = Date.now();
    let outcome: JobOutcome;
    try {
      outcome = job.type === INGEST_JOB_TYPE ? await runIngest(job) : "skipped";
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
    return outcome;
  }

  /** Claims and runs at most one job. Returns null when the queue was empty. */
  async function tick(): Promise<JobOutcome | null> {
    const job = await store.claimNextJob(workerId, [INGEST_JOB_TYPE], config.leaseSeconds);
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
