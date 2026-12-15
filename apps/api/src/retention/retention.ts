import type { Logger } from "../lib/logger";

/**
 * M9 conversation retention (migration 0018, Owen 2026-12-15): a loop in the worker process that deletes
 * conversations with no activity for `retentionMonths`, with their messages, citations and feedback.
 * Conversations linked to an HR request are kept (the database function skips them).
 *
 * Runs shortly after the worker starts, then once a day. Each run deletes in batches until nothing is left
 * (bounded per run). Logs counts only: never ids, titles or message text.
 */

export interface PurgedCompany {
  companyId: string;
  conversations: number;
  messages: number;
}

export interface RetentionStore {
  /** Deletes up to `batchSize` expired conversations; returns what was deleted, per company. */
  purgeExpired(retentionMonths: number, batchSize: number): Promise<PurgedCompany[]>;
}

export interface RetentionConfig {
  retentionMonths: number;
  /** Conversations per database call (default 200). */
  batchSize?: number;
  /** Upper bound on batches per run, so one run can't hold the worker for long (default 50). */
  maxBatchesPerRun?: number;
  /** Delay before the first run after start (default 60 s). */
  firstRunDelayMs?: number;
  /** Time between runs (default 24 h). */
  intervalMs?: number;
}

export interface RetentionRunResult {
  conversations: number;
  messages: number;
  companies: number;
  batches: number;
  /** True when the run stopped at maxBatchesPerRun with more possibly left (the next run continues). */
  capped: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function createRetentionJob(deps: { store: RetentionStore; config: RetentionConfig; logger: Logger }) {
  const { store, logger } = deps;
  const months = deps.config.retentionMonths;
  if (!Number.isInteger(months) || months < 1 || months > 120) {
    throw new Error("retentionMonths must be a whole number from 1 to 120");
  }
  const batchSize = deps.config.batchSize ?? 200;
  const maxBatches = deps.config.maxBatchesPerRun ?? 50;
  const firstRunDelayMs = deps.config.firstRunDelayMs ?? 60_000;
  const intervalMs = deps.config.intervalMs ?? DAY_MS;

  async function runOnce(): Promise<RetentionRunResult> {
    const result: RetentionRunResult = {
      conversations: 0,
      messages: 0,
      companies: 0,
      batches: 0,
      capped: false,
    };
    const companies = new Set<string>();
    while (result.batches < maxBatches) {
      const purged = await store.purgeExpired(months, batchSize);
      result.batches += 1;
      let deleted = 0;
      for (const p of purged) {
        deleted += p.conversations;
        result.messages += p.messages;
        companies.add(p.companyId);
      }
      result.conversations += deleted;
      if (deleted < batchSize) break;
      if (result.batches === maxBatches) result.capped = true;
    }
    result.companies = companies.size;
    if (result.conversations > 0 || result.capped) {
      logger.info(
        {
          conversations: result.conversations,
          messages: result.messages,
          companies: result.companies,
          retentionMonths: months,
          capped: result.capped,
        },
        "expired conversations deleted",
      );
    }
    return result;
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
    runOnce,
    start() {
      if (loop) return;
      loop = (async () => {
        await sleep(firstRunDelayMs);
        while (!stopping) {
          try {
            await runOnce();
          } catch (err) {
            logger.error({ errorName: (err as Error)?.name }, "conversation retention run failed");
          }
          if (!stopping) await sleep(intervalMs);
        }
      })();
    },
    async stop() {
      stopping = true;
      wake?.();
      await loop;
    },
  };
}

export type RetentionJob = ReturnType<typeof createRetentionJob>;
