import { describe, expect, it, vi } from "vitest";
import { incidentWebhookPayloadSchema } from "@owentech/shared";
import { createNotifier, type ClaimedAlert, type OutboxStore } from "./notifier";
import { verifySignature } from "./signature";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const NOW = new Date("2026-12-14T10:00:00Z");

const alert = (over: Partial<ClaimedAlert> = {}): ClaimedAlert => ({
  id: "6b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  incidentId: "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  attempt: 1,
  maxAttempts: 8,
  payload: {
    incidentId: "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
    shortId: "3f2a9c1b",
    fingerprint: "ops:alerts.simulation:-",
    severity: "warning",
    service: "ops",
    eventType: "alerts.simulation",
    detailCode: null,
    summary: "Test incident from npm run simulate:incident. No action needed.",
    companyId: null,
    occurrenceCount: 1,
    firstSeenAt: "2026-12-14T09:59:00+00:00",
    lastSeenAt: "2026-12-14T09:59:00+00:00",
    correlationId: null,
    followUp: false,
  },
  ...over,
});

/** A fake outbox that mimics app.finish_outbox: retry, or dead_letter after the last attempt. */
function fakeStore(queue: ClaimedAlert[]) {
  const finished: { id: string; ok: boolean; code: string | null }[] = [];
  let current: ClaimedAlert | null = null;
  const store: OutboxStore = {
    claim: vi.fn(async () => (current = queue.shift() ?? null)),
    finish: vi.fn(async (id, ok, code) => {
      finished.push({ id, ok, code });
      if (ok) return "sent";
      return current && current.attempt >= current.maxAttempts ? "dead_letter" : "failed";
    }),
  };
  return { store, finished };
}

const logger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) as never;

function notifier(store: OutboxStore, fetchFn: typeof fetch, log = logger()) {
  return createNotifier({
    store,
    config: {
      webhookUrl: "https://n8n.example.test/webhook/x",
      secret: SECRET,
      timeoutMs: 1000,
      pollIntervalMs: 10,
    },
    environment: "staging",
    appUrl: "https://app.example.test",
    logger: log,
    workerId: "test-worker",
    fetchFn,
    now: () => NOW,
  });
}

describe("incident notifier", () => {
  it("posts a signed, allowlisted alert that the receiver can verify, and marks it sent", async () => {
    const { store, finished } = fakeStore([alert()]);
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    expect(await notifier(store, fetchFn as never).tick()).toBe("sent");

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://n8n.example.test/webhook/x");
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    const body = String(init.body);
    expect(
      verifySignature(
        SECRET,
        { signature: headers["X-OwenTech-Signature"], timestamp: headers["X-OwenTech-Timestamp"] },
        body,
        Math.floor(NOW.getTime() / 1000),
      ),
    ).toEqual({ ok: true });
    expect(headers["X-OwenTech-Delivery"]).toBe(alert().id);
    expect(incidentWebhookPayloadSchema.parse(JSON.parse(body)).environment).toBe("staging");
    expect(finished).toEqual([{ id: alert().id, ok: true, code: null }]);
  });

  it("records a retry on HTTP errors, timeouts and network failures", async () => {
    for (const [respond, code] of [
      [async () => new Response("no", { status: 502 }), "http_502"],
      [async () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" })), "timeout"],
      [async () => Promise.reject(new TypeError("fetch failed")), "network"],
    ] as const) {
      const { store, finished } = fakeStore([alert()]);
      expect(await notifier(store, vi.fn(respond) as never).tick()).toBe("failed");
      expect(finished[0]).toMatchObject({ ok: false, code });
    }
  });

  it("dead-letters on the last attempt and logs only ids and codes", async () => {
    const { store } = fakeStore([alert({ attempt: 8 })]);
    const log = logger() as unknown as { error: ReturnType<typeof vi.fn> };
    expect(
      await notifier(
        store,
        vi.fn(async () => new Response("", { status: 500 })) as never,
        log as never,
      ).tick(),
    ).toBe("dead_letter");
    const logged = JSON.stringify(log.error.mock.calls);
    expect(logged).toContain("http_500");
    expect(logged).not.toContain("n8n.example.test");
    expect(logged).not.toContain(SECRET);
  });

  it("never sends a payload that fails the allowlist", async () => {
    const { store, finished } = fakeStore([
      alert({ payload: { ...(alert().payload as object), detailCode: "free text here" } }),
    ]);
    const fetchFn = vi.fn();
    expect(await notifier(store, fetchFn as never).tick()).toBe("failed");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(finished[0]).toMatchObject({ ok: false, code: "invalid_payload" });
  });

  it("does nothing when no alert is due", async () => {
    const { store } = fakeStore([]);
    expect(await notifier(store, vi.fn() as never).tick()).toBeNull();
  });
});
