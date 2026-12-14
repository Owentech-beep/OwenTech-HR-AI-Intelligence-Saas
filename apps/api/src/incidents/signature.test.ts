import { describe, expect, it } from "vitest";
import { signBody, verifySignature } from "./signature";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const BODY = JSON.stringify({ incidentId: "x", summary: "test" });
const NOW = 1_797_000_000;

describe("webhook signature (threat model T12)", () => {
  it("round-trips: the receiver accepts what the notifier signed", () => {
    const signature = signBody(SECRET, NOW, BODY);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifySignature(SECRET, { signature, timestamp: String(NOW) }, BODY, NOW + 10)).toEqual({
      ok: true,
    });
  });

  it("rejects a wrong secret, a changed body, a changed timestamp and missing headers", () => {
    const signature = signBody(SECRET, NOW, BODY);
    const ts = String(NOW);
    expect(
      verifySignature("another-secret-0123456789abcdef0123456789", { signature, timestamp: ts }, BODY, NOW),
    ).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifySignature(SECRET, { signature, timestamp: ts }, BODY.replace("test", "tset"), NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(verifySignature(SECRET, { signature, timestamp: String(NOW + 1) }, BODY, NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(verifySignature(SECRET, { signature: null, timestamp: ts }, BODY, NOW)).toEqual({
      ok: false,
      reason: "missing_headers",
    });
    expect(verifySignature(SECRET, { signature: "sha256=short", timestamp: ts }, BODY, NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses replays older than 5 minutes and timestamps from the future", () => {
    const signature = signBody(SECRET, NOW, BODY);
    expect(verifySignature(SECRET, { signature, timestamp: String(NOW) }, BODY, NOW + 301)).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
    expect(verifySignature(SECRET, { signature, timestamp: String(NOW) }, BODY, NOW - 301)).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
    expect(verifySignature(SECRET, { signature, timestamp: "12ab" }, BODY, NOW)).toEqual({
      ok: false,
      reason: "bad_timestamp",
    });
  });
});
