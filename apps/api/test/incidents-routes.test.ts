import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  COMPANY_SELECTION_HEADER,
  errorEnvelopeSchema,
  platformIncidentsResponseSchema,
} from "@owentech/shared";
import { ChatProviderError } from "../src/ai/chat-provider";
import type { IncidentRecord } from "../src/incidents/types";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "./support/fake-knowledge";
import { FakeEmbedder, fakeVector } from "./support/fake-embedder";
import { FakeAssistantWorld, FakeChatProvider } from "./support/fake-assistant";
import { FakeIncidentWorld } from "./support/fake-incidents";

/**
 * M8: which problems get reported as incidents (and which don't), and the platform incident routes, over
 * in-memory stores. Counting, thresholds, the outbox and RLS are SQL: test/integration/incidents.int.test.ts.
 */
type User = { id: string; email: string };
const NOW = new Date("2026-12-14T08:00:00Z");
const LEAVE = "Employees earn fifteen days of paid annual leave each year, requested through the HR portal.";

let store: FakeDataStore;
let incidents: FakeIncidentWorld;
let provider: FakeChatProvider;
let app: Express;
let tokenFor: (u: User) => Promise<string>;
let coA: string;
let coB: string;
const users: Record<string, User> = {};

beforeEach(async () => {
  store = new FakeDataStore();
  const knowledge = new FakeKnowledgeWorld();
  knowledge.clock = () => NOW;
  const world = new FakeAssistantWorld(knowledge);
  world.clock = () => NOW;
  incidents = new FakeIncidentWorld();
  provider = new FakeChatProvider();
  coA = store.addCompany({ name: "Alpha Foods" }).id;
  coB = store.addCompany({ name: "Beta Logistics" }).id;
  users.employee = store.addUser("employee@alpha.example");
  store.addMembership(coA, users.employee.id, "employee");
  users.admin = store.addUser("admin@alpha.example");
  store.addMembership(coA, users.admin.id, "company_admin");
  users.owner = store.addUser("owner@owentech.example");
  store.state.platformAdmins.push(users.owner.id);
  incidents.platformAdmins.add(users.owner.id);
  knowledge.seedActiveDocument(coA, {
    title: "Leave policy",
    chunks: [{ text: LEAVE, sectionTitle: "Annual leave", pageNumber: 2 }],
    embed: fakeVector,
  });
  ({ app, tokenFor } = await buildTestApp(store, {
    now: () => NOW,
    knowledge: {
      store: knowledge.knowledgeStore(),
      storage: new FakeDocumentStorage(),
      embedder: new FakeEmbedder(),
      minSimilarity: 0.3,
    },
    assistant: {
      store: world.store(),
      provider,
      config: { routing: { weakSimilarity: 0.2, longQuestionChars: 400 } },
    },
    incidents,
  }));
});

const auth = async (who: string) => `Bearer ${await tokenFor(users[who]!)}`;

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

const incident = (over: Partial<IncidentRecord> = {}): IncidentRecord => ({
  id: "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  companyId: null,
  companyName: null,
  severity: "error",
  service: "ai",
  eventType: "ai.chat_provider_failed",
  detailCode: "http_529",
  summary: "The AI chat provider (Claude) is failing repeatedly: errors, rate limits or timeouts.",
  correlationId: "req-1",
  status: "dead_letter",
  occurrenceCount: 12,
  firstSeenAt: new Date("2026-12-14T07:00:00Z"),
  lastSeenAt: new Date("2026-12-14T07:50:00Z"),
  resolvedAt: null,
  resolutionNote: null,
  alert: { status: "dead_letter", attempts: 8, nextAttemptAt: null, error: "http_502" },
  ...over,
});

describe("what gets reported", () => {
  it("reports an unexpected 500 with a safe error class and the request id, and still answers normally", async () => {
    store.asUser = () => {
      throw new TypeError("cannot read the secret of undefined");
    };
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await auth("employee"));
    expectError(res, 500, "INTERNAL_ERROR");
    expect(incidents.of("api.unhandled_error")).toEqual([
      {
        eventType: "api.unhandled_error",
        detailCode: "typeerror",
        correlationId: res.body.error.requestId,
        companyId: null,
      },
    ]);
    expect(JSON.stringify(incidents.recorded)).not.toContain("secret");
  });

  it("does not report ordinary 404s, validation errors or permission refusals", async () => {
    await request(app)
      .get("/api/v1/nowhere")
      .set("Authorization", await auth("employee"));
    await request(app)
      .post("/api/v1/conversations")
      .set("Authorization", await auth("employee"))
      .send({ nope: 1 });
    await request(app)
      .get("/api/v1/company/members")
      .set("Authorization", await auth("employee"));
    await request(app)
      .get("/api/v1/platform/incidents")
      .set("Authorization", await auth("employee"));
    expect(incidents.recorded).toEqual([]);
  });

  it("still answers when recording the incident fails", async () => {
    incidents.failWrites = true;
    store.asUser = () => {
      throw new TypeError("boom");
    };
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await auth("employee"));
    expectError(res, 500, "INTERNAL_ERROR");
  });

  it("reports a request for another company's workspace, without the company or user id", async () => {
    const res = await request(app)
      .get("/api/v1/conversations")
      .set("Authorization", await auth("employee"))
      .set(COMPANY_SELECTION_HEADER, coB);
    expectError(res, 403, "TENANT_MISMATCH");
    const [r] = incidents.of("security.tenant_mismatch");
    expect(r).toMatchObject({ detailCode: null, companyId: null });
    expect(JSON.stringify(incidents.recorded)).not.toContain(coB);
    expect(JSON.stringify(incidents.recorded)).not.toContain(users.employee!.id);
  });

  it("reports Claude failures with the HTTP status as the code, but not a missing key", async () => {
    provider.reply({ kind: "error", error: new ChatProviderError("unavailable", 529) });
    const conv = await request(app)
      .post("/api/v1/conversations")
      .set("Authorization", await auth("employee"))
      .send({});
    const res = await request(app)
      .post(`/api/v1/conversations/${conv.body.conversation.id}/messages`)
      .set("Authorization", await auth("employee"))
      .send({
        content: "How many days of annual leave do I get each year?",
        clientMessageId: crypto.randomUUID(),
      });
    expectError(res, 503, "SERVICE_UNAVAILABLE");
    expect(incidents.of("ai.chat_provider_failed")).toEqual([
      expect.objectContaining({ detailCode: "http_529", companyId: null }),
    ]);
    // A 503 we chose to return is not also an "unhandled error".
    expect(incidents.of("api.unhandled_error")).toEqual([]);
  });
});

describe("platform incident routes", () => {
  it("are for OwenTech platform admins only", async () => {
    for (const who of ["employee", "admin"]) {
      expectError(
        await request(app)
          .get("/api/v1/platform/incidents")
          .set("Authorization", await auth(who)),
        403,
        "FORBIDDEN",
      );
      expectError(
        await request(app)
          .post(`/api/v1/platform/incidents/${incident().id}/resolve`)
          .set("Authorization", await auth(who))
          .send({ note: "fixed" }),
        403,
        "FORBIDDEN",
      );
    }
  });

  it("lists open incidents with their alert state", async () => {
    incidents.incidents.push(
      incident(),
      incident({ id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", status: "resolved" }),
    );
    const res = await request(app)
      .get("/api/v1/platform/incidents")
      .set("Authorization", await auth("owner"));
    expect(res.status).toBe(200);
    const body = platformIncidentsResponseSchema.parse(res.body);
    expect(body.incidents).toHaveLength(1);
    expect(body.incidents[0]).toMatchObject({
      status: "dead_letter",
      alert: { status: "dead_letter", error: "http_502" },
    });
    const all = await request(app)
      .get("/api/v1/platform/incidents?status=all")
      .set("Authorization", await auth("owner"));
    expect(all.body.incidents).toHaveLength(2);
    const bad = await request(app)
      .get("/api/v1/platform/incidents?status=everything")
      .set("Authorization", await auth("owner"));
    expectError(bad, 400, "VALIDATION_FAILED");
  });

  it("resolves with a note, refuses an empty note or an ID number, and 404s an unknown incident", async () => {
    incidents.incidents.push(incident());
    const url = `/api/v1/platform/incidents/${incident().id}/resolve`;
    expectError(
      await request(app)
        .post(url)
        .set("Authorization", await auth("owner"))
        .send({ note: "  " }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await request(app)
        .post(url)
        .set("Authorization", await auth("owner"))
        .send({ note: "Caller 8001015009087 said so" }),
      400,
      "VALIDATION_FAILED",
    );
    const ok = await request(app)
      .post(url)
      .set("Authorization", await auth("owner"))
      .send({ note: "Anthropic outage over" });
    expect(ok.status).toBe(204);
    expect(incidents.resolved).toEqual([expect.objectContaining({ note: "Anthropic outage over" })]);
    expectError(
      await request(app)
        .post(url)
        .set("Authorization", await auth("owner"))
        .send({ note: "again" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("re-sends an undelivered alert", async () => {
    incidents.incidents.push(incident());
    const url = `/api/v1/platform/incidents/${incident().id}/retry-alert`;
    expect(
      (
        await request(app)
          .post(url)
          .set("Authorization", await auth("owner"))
      ).status,
    ).toBe(204);
    expect(incidents.retried).toEqual([incident().id]);
    expectError(
      await request(app)
        .post(url)
        .set("Authorization", await auth("owner")),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});
