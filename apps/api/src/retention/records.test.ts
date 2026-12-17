import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../lib/logger";
import { createRecordsRetentionJob, type RecordsRetentionStore } from "./records";

/** A store holding `requests` expired requests (one comment each) and `audit` expired audit events. */
function storeWith(requests: number, audit: number) {
  let reqLeft = requests;
  let auditLeft = audit;
  const calls: string[] = [];
  const store: RecordsRetentionStore = {
    async purgeExpiredRequests(months, batch) {
      calls.push(`requests:${months}:${batch}`);
      const n = Math.min(batch, reqLeft);
      reqLeft -= n;
      return { requests: n, comments: n };
    },
    async purgeExpiredAuditEvents(months, batch) {
      calls.push(`audit:${months}:${batch}`);
      const n = Math.min(batch, auditLeft);
      auditLeft -= n;
      return { events: n };
    },
  };
  return { store, calls };
}

const silent = createLogger("silent", "records-retention-test");

describe("records retention job (M10: HR requests and audit events)", () => {
  it("deletes requests first, then audit events, in batches, with the configured months", async () => {
    const { store, calls } = storeWith(25, 5);
    const job = createRecordsRetentionJob({
      store,
      config: { requestMonths: 36, auditMonths: 48, requestBatchSize: 10, auditBatchSize: 10 },
      logger: silent,
    });
    expect(await job.runOnce()).toEqual({ requests: 25, comments: 25, auditEvents: 5, capped: false });
    expect(calls).toEqual(["requests:36:10", "requests:36:10", "requests:36:10", "audit:48:10"]);
  });

  it("stops each part at maxBatchesPerRun and says more may be left", async () => {
    const { store, calls } = storeWith(100, 0);
    const job = createRecordsRetentionJob({
      store,
      config: { requestMonths: 36, auditMonths: 36, requestBatchSize: 10, maxBatchesPerRun: 3 },
      logger: silent,
    });
    const r = await job.runOnce();
    expect(r).toMatchObject({ requests: 30, capped: true });
    expect(calls.filter((c) => c.startsWith("requests"))).toHaveLength(3);
    expect(calls.filter((c) => c.startsWith("audit"))).toHaveLength(1);
  });

  it("logs counts only, and nothing when nothing expired", async () => {
    const logger = createLogger("silent", "records-retention-test");
    const info = vi.spyOn(logger, "info");
    await createRecordsRetentionJob({
      store: storeWith(0, 0).store,
      config: { requestMonths: 36, auditMonths: 36 },
      logger,
    }).runOnce();
    expect(info).not.toHaveBeenCalled();
    await createRecordsRetentionJob({
      store: storeWith(2, 3).store,
      config: { requestMonths: 36, auditMonths: 40 },
      logger,
    }).runOnce();
    expect(info.mock.calls[0]![0]).toEqual({
      requests: 2,
      comments: 2,
      auditEvents: 3,
      requestMonths: 36,
      auditMonths: 40,
      capped: false,
    });
  });

  it("refuses anything under 36 months (or over 120), for either part", () => {
    const { store } = storeWith(0, 0);
    for (const bad of [0, 12, 35, 121, 36.5]) {
      expect(() =>
        createRecordsRetentionJob({ store, config: { requestMonths: bad, auditMonths: 36 }, logger: silent }),
      ).toThrow(/requestMonths/);
      expect(() =>
        createRecordsRetentionJob({ store, config: { requestMonths: 36, auditMonths: bad }, logger: silent }),
      ).toThrow(/auditMonths/);
    }
  });

  it("runs after the first delay, keeps going after an error, and stops cleanly", async () => {
    vi.useFakeTimers();
    try {
      let runs = 0;
      const store: RecordsRetentionStore = {
        async purgeExpiredRequests() {
          runs += 1;
          if (runs === 1) throw new Error("database unavailable");
          return { requests: 0, comments: 0 };
        },
        async purgeExpiredAuditEvents() {
          return { events: 0 };
        },
      };
      const logger = createLogger("silent", "records-retention-test");
      const error = vi.spyOn(logger, "error");
      const job = createRecordsRetentionJob({
        store,
        config: { requestMonths: 36, auditMonths: 36, firstRunDelayMs: 1000, intervalMs: 5000 },
        logger,
      });
      job.start();
      await vi.advanceTimersByTimeAsync(999);
      expect(runs).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(runs).toBe(1);
      expect(error).toHaveBeenCalledWith({ errorName: "Error" }, "records retention run failed");
      await vi.advanceTimersByTimeAsync(5000);
      expect(runs).toBe(2);
      await job.stop();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(runs).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
