import type { Logger } from "../lib/logger";
import { scheduleDaily } from "./schedule";

/**
 * M10 records retention (migration 0021, Owen 2026-12-17, decisions F3): deletes HR requests closed more than
 * `requestMonths` ago (with their comments) and audit events older than `auditMonths`. Never under 36 months:
 * the config refuses it, and so does the database.
 *
 * Runs 30 s after the worker starts (before the conversation job's 60 s, so the conversations these requests
 * release are removed in the same round), then once a day. Each part deletes in batches until a batch comes
 * back short, bounded per run. Logs counts only: never ids, subjects or comment text.
 */

export interface RecordsRetentionStore {
  /** Deletes up to `batchSize` expired closed requests with their comments; totals across companies. */
  purgeExpiredRequests(months: number, batchSize: number): Promise<{ requests: number; comments: number }>;
  /** Deletes up to `batchSize` expired audit events; total across companies. */
  purgeExpiredAuditEvents(months: number, batchSize: number): Promise<{ events: number }>;
}

export interface RecordsRetentionConfig {
  requestMonths: number;
  auditMonths: number;
  /** Requests per database call (default 200). */
  requestBatchSize?: number;
  /** Audit events per database call (default 1000). */
  auditBatchSize?: number;
  /** Upper bound on batches per part per run (default 50). */
  maxBatchesPerRun?: number;
  firstRunDelayMs?: number;
  intervalMs?: number;
}

export interface RecordsRetentionResult {
  requests: number;
  comments: number;
  auditEvents: number;
  /** True when a part stopped at maxBatchesPerRun with more possibly left (the next run continues). */
  capped: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function checkMonths(name: string, months: number) {
  if (!Number.isInteger(months) || months < 36 || months > 120) {
    throw new Error(`${name} must be a whole number from 36 to 120`);
  }
}

export function createRecordsRetentionJob(deps: {
  store: RecordsRetentionStore;
  config: RecordsRetentionConfig;
  logger: Logger;
}) {
  const { store, logger, config } = deps;
  checkMonths("requestMonths", config.requestMonths);
  checkMonths("auditMonths", config.auditMonths);
  const requestBatch = config.requestBatchSize ?? 200;
  const auditBatch = config.auditBatchSize ?? 1000;
  const maxBatches = config.maxBatchesPerRun ?? 50;

  /** Calls `purge` until a batch comes back short or the cap is hit; returns whether it was capped. */
  async function drain(purge: () => Promise<number>, batchSize: number): Promise<boolean> {
    for (let batch = 1; batch <= maxBatches; batch += 1) {
      if ((await purge()) < batchSize) return false;
    }
    return true;
  }

  async function runOnce(): Promise<RecordsRetentionResult> {
    const result: RecordsRetentionResult = { requests: 0, comments: 0, auditEvents: 0, capped: false };
    // Requests first: their audit rows ("requests.expired") are new, so the audit part never removes them.
    const requestsCapped = await drain(async () => {
      const r = await store.purgeExpiredRequests(config.requestMonths, requestBatch);
      result.requests += r.requests;
      result.comments += r.comments;
      return r.requests;
    }, requestBatch);
    const auditCapped = await drain(async () => {
      const r = await store.purgeExpiredAuditEvents(config.auditMonths, auditBatch);
      result.auditEvents += r.events;
      return r.events;
    }, auditBatch);
    result.capped = requestsCapped || auditCapped;

    if (result.requests > 0 || result.auditEvents > 0 || result.capped) {
      logger.info(
        {
          requests: result.requests,
          comments: result.comments,
          auditEvents: result.auditEvents,
          requestMonths: config.requestMonths,
          auditMonths: config.auditMonths,
          capped: result.capped,
        },
        "expired HR requests and audit events deleted",
      );
    }
    return result;
  }

  const schedule = scheduleDaily(runOnce, {
    firstRunDelayMs: config.firstRunDelayMs ?? 30_000,
    intervalMs: config.intervalMs ?? DAY_MS,
    logger,
    failureMessage: "records retention run failed",
  });

  return { runOnce, start: schedule.start, stop: schedule.stop };
}

export type RecordsRetentionJob = ReturnType<typeof createRecordsRetentionJob>;
