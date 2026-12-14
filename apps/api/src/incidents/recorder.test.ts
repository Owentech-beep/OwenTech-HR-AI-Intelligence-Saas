import { describe, expect, it, vi } from "vitest";
import { createIncidentRecorder, errorClass, toDetailCode } from "./recorder";

const logger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() });

describe("incident recorder", () => {
  it("turns error details into short codes and never keeps a message", () => {
    expect(toDetailCode("HTTP 529!")).toBe("http_529");
    expect(toDetailCode("knowledge.ingest")).toBe("knowledge.ingest");
    expect(toDetailCode("!!!")).toBeNull();
    expect(toDetailCode(42)).toBeNull();
    expect(errorClass(Object.assign(new Error("permission denied for table x"), { code: "42501" }))).toBe(
      "pg_42501",
    );
    expect(errorClass({ cause: { code: "08006" } })).toBe("pg_08006");
    expect(errorClass(new TypeError("cannot read secret of undefined"))).toBe("typeerror");
    expect(errorClass(null)).toBe("unknown");
  });

  it("passes safe values through and drops malformed correlation and company ids", async () => {
    const store = { recordIncident: vi.fn().mockResolvedValue(undefined) };
    const rec = createIncidentRecorder({ store, logger: logger() as never });
    await rec.record("usage.cost_guardrail", {
      detailCode: "Month 2026-12",
      correlationId: "bad id with spaces",
      companyId: "not-a-uuid",
    });
    expect(store.recordIncident).toHaveBeenCalledWith("usage.cost_guardrail", "month_2026_12", null, null);
  });

  it("never throws, and pauses for a while after a failed write", async () => {
    let t = 0;
    const store = {
      recordIncident: vi.fn().mockRejectedValue(Object.assign(new Error("db down"), { code: "08006" })),
    };
    const log = logger();
    const rec = createIncidentRecorder({ store, logger: log as never, pauseMs: 1000, now: () => t });
    await expect(rec.record("api.unhandled_error")).resolves.toBeUndefined();
    await rec.record("api.unhandled_error");
    expect(store.recordIncident).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      { eventType: "api.unhandled_error", errorClass: "pg_08006" },
      expect.any(String),
    );
    t = 1001;
    await rec.record("api.unhandled_error");
    expect(store.recordIncident).toHaveBeenCalledTimes(2);
  });
});
