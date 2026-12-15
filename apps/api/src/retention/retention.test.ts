import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../lib/logger";
import { createRetentionJob, type PurgedCompany, type RetentionStore } from "./retention";

/** A store holding `total` expired conversations (2 messages each) spread over two companies. */
function storeWith(total: number) {
  let left = total;
  const calls: { months: number; batch: number }[] = [];
  const store: RetentionStore = {
    async purgeExpired(months, batch) {
      calls.push({ months, batch });
      const n = Math.min(batch, left);
      left -= n;
      if (n === 0) return [];
      const a = Math.ceil(n / 2);
      const out: PurgedCompany[] = [{ companyId: "co-a", conversations: a, messages: a * 2 }];
      if (n - a > 0) out.push({ companyId: "co-b", conversations: n - a, messages: (n - a) * 2 });
      return out;
    },
  };
  return { store, calls, left: () => left };
}

const silent = createLogger("silent", "retention-test");

describe("conversation retention job (M9)", () => {
  it("deletes in batches until a batch comes back short, passing the configured months", async () => {
    const { store, calls, left } = storeWith(25);
    const job = createRetentionJob({ store, config: { retentionMonths: 12, batchSize: 10 }, logger: silent });
    expect(await job.runOnce()).toEqual({
      conversations: 25,
      messages: 50,
      companies: 2,
      batches: 3,
      capped: false,
    });
    expect(calls).toEqual([
      { months: 12, batch: 10 },
      { months: 12, batch: 10 },
      { months: 12, batch: 10 },
    ]);
    expect(left()).toBe(0);
  });

  it("an exact multiple of the batch size needs one more (empty) call to know it's done", async () => {
    const { store, calls } = storeWith(20);
    const job = createRetentionJob({ store, config: { retentionMonths: 6, batchSize: 10 }, logger: silent });
    expect((await job.runOnce()).batches).toBe(3);
    expect(calls).toHaveLength(3);
  });

  it("stops at maxBatchesPerRun and says more may be left (the next run continues)", async () => {
    const { store, left } = storeWith(100);
    const job = createRetentionJob({
      store,
      config: { retentionMonths: 12, batchSize: 10, maxBatchesPerRun: 3 },
      logger: silent,
    });
    expect(await job.runOnce()).toMatchObject({ conversations: 30, batches: 3, capped: true });
    expect(left()).toBe(70);
  });

  it("nothing expired: one call, nothing logged", async () => {
    const { store } = storeWith(0);
    const logger = createLogger("silent", "retention-test");
    const info = vi.spyOn(logger, "info");
    const job = createRetentionJob({ store, config: { retentionMonths: 12 }, logger });
    expect(await job.runOnce()).toEqual({
      conversations: 0,
      messages: 0,
      companies: 0,
      batches: 1,
      capped: false,
    });
    expect(info).not.toHaveBeenCalled();
  });

  it("logs counts only: no company ids", async () => {
    const { store } = storeWith(3);
    const logger = createLogger("silent", "retention-test");
    const info = vi.spyOn(logger, "info");
    await createRetentionJob({ store, config: { retentionMonths: 12 }, logger }).runOnce();
    expect(info).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(info.mock.calls[0]);
    expect(logged).not.toContain("co-a");
    expect(logged).not.toContain("co-b");
    expect(info.mock.calls[0]![0]).toEqual({
      conversations: 3,
      messages: 6,
      companies: 2,
      retentionMonths: 12,
      capped: false,
    });
  });

  it("refuses retention months outside 1..120", () => {
    const { store } = storeWith(0);
    for (const months of [0, 121, 1.5, Number.NaN]) {
      expect(
        () => createRetentionJob({ store, config: { retentionMonths: months }, logger: silent }),
        String(months),
      ).toThrow(/1 to 120/);
    }
  });

  it("runs after the first delay, keeps going after an error, and stops cleanly", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const store: RetentionStore = {
        async purgeExpired() {
          calls += 1;
          if (calls === 1) throw new Error("db down");
          return [];
        },
      };
      const logger = createLogger("silent", "retention-test");
      const error = vi.spyOn(logger, "error");
      const job = createRetentionJob({
        store,
        config: { retentionMonths: 12, firstRunDelayMs: 1000, intervalMs: 5000 },
        logger,
      });
      job.start();
      await vi.advanceTimersByTimeAsync(999);
      expect(calls).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toBe(1);
      expect(error).toHaveBeenCalledWith({ errorName: "Error" }, "conversation retention run failed");
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toBe(2);
      await job.stop();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
