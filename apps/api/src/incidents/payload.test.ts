import { describe, expect, it } from "vitest";
import { incidentWebhookPayloadSchema } from "@owentech/shared";
import { buildWebhookPayload, scrubSummary } from "./payload";

const ID = "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const CTX = {
  environment: "staging" as const,
  appUrl: "https://app.example.test/",
  sentAt: new Date("2026-12-14T10:00:00Z"),
};

const stored = (over: Record<string, unknown> = {}) => ({
  incidentId: ID,
  shortId: "3f2a9c1b",
  fingerprint: "ai:ai.chat_provider_failed:http_529",
  severity: "error",
  service: "ai",
  eventType: "ai.chat_provider_failed",
  detailCode: "http_529",
  summary: "The AI chat provider (Claude) is failing repeatedly: errors, rate limits or timeouts.",
  companyId: null,
  occurrenceCount: 7,
  firstSeenAt: "2026-12-14T09:50:00.123456+00:00",
  lastSeenAt: "2026-12-14T09:59:00+00:00",
  correlationId: "req-123",
  followUp: false,
  ...over,
});

// Synthetic fixtures only: none of these are real people, documents or keys.
const CHAT = "My manager Thandi said I can't take leave, my ID is 9001015009087";
const DOC = "Section 4.2: Employees accrue 1.25 days of annual leave per month of service.";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXRlc3Q";
const KEY = "sk-ant-api03-FAKEFAKEFAKEFAKE";
const STACK = "Error: boom\n    at runPipeline (/app/dist/assistant/service.js:120:15)";

describe("incident payload sanitiser (threat model T11)", () => {
  it("builds the allowlisted body with environment, dashboard link and send time", () => {
    const p = buildWebhookPayload(stored(), CTX);
    expect(p).not.toBeNull();
    expect(incidentWebhookPayloadSchema.parse(p)).toEqual(p);
    expect(p).toMatchObject({
      version: 1,
      shortId: "3f2a9c1b",
      environment: "staging",
      dashboardUrl: `https://app.example.test/platform#incident-${ID}`,
      sentAt: "2026-12-14T10:00:00.000Z",
      firstSeenAt: "2026-12-14T09:50:00.123Z",
      occurrenceCount: 7,
    });
  });

  it("drops every field that isn't on the allowlist, whatever it contains", () => {
    const p = buildWebhookPayload(
      stored({
        question: CHAT,
        document: DOC,
        accessToken: TOKEN,
        apiKey: KEY,
        stack: STACK,
        email: "x@y.test",
      }),
      CTX,
    );
    const body = JSON.stringify(p);
    for (const leak of [
      CHAT,
      DOC,
      TOKEN,
      KEY,
      "runPipeline",
      "x@y.test",
      "question",
      "accessToken",
      "stack",
    ]) {
      expect(body).not.toContain(leak);
    }
  });

  it("scrubs personal data, tokens, keys and stack frames out of the summary", () => {
    const dirty = `Failed for thandi@example.test with ${TOKEN} and ${KEY} id 9001015009087 ${STACK} postgres://u:p@h/db`;
    const clean = scrubSummary(dirty);
    for (const leak of ["thandi@example.test", TOKEN, KEY, "9001015009087", "service.js:120", "u:p@h"]) {
      expect(clean).not.toContain(leak);
    }
    expect(clean.length).toBeLessThanOrEqual(200);
  });

  it("refuses to send a payload with free text where only a code belongs", () => {
    expect(buildWebhookPayload(stored({ detailCode: CHAT }), CTX)).toBeNull();
    expect(buildWebhookPayload(stored({ correlationId: STACK }), CTX)).toBeNull();
    expect(buildWebhookPayload(stored({ eventType: "made.up" }), CTX)).toBeNull();
    expect(buildWebhookPayload(stored({ companyId: "Acacia Logistics" }), CTX)).toBeNull();
    expect(buildWebhookPayload(stored({ summary: "" }), CTX)).toBeNull();
    expect(buildWebhookPayload(null, CTX)).toBeNull();
    expect(buildWebhookPayload([stored()], CTX)).toBeNull();
  });
});
