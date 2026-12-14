import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  companyDashboardResponseSchema,
  companyUsageResponseSchema,
  entitlementsResponseSchema,
  errorEnvelopeSchema,
  platformHealthResponseSchema,
  platformUsageResponseSchema,
  type CompanyRole,
} from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "./support/fake-knowledge";
import { FakeEmbedder, fakeVector } from "./support/fake-embedder";
import { FakeAssistantWorld, FakeChatProvider } from "./support/fake-assistant";
import { FakeUsageWorld, unitsForCost } from "./support/fake-usage";

/**
 * M7: plan features, the monthly AI allowance, usage warnings and the platform endpoints, over in-memory stores.
 * The SQL (unit trigger, seat guards, RLS, functions) is covered by test/integration/usage.int.test.ts.
 */
type User = { id: string; email: string };
const ROLES: CompanyRole[] = ["company_admin", "hr_manager", "line_manager", "employee"];
const NOW = new Date("2026-12-14T08:00:00Z");
const LEAVE = "Employees earn fifteen days of paid annual leave each year, requested through the HR portal.";
const LEAVE_Q = "How many days of annual leave do I get each year?";

let store: FakeDataStore;
let knowledge: FakeKnowledgeWorld;
let world: FakeAssistantWorld;
let usage: FakeUsageWorld;
let embedder: FakeEmbedder;
let provider: FakeChatProvider;
let app: Express;
let tokenFor: (u: User) => Promise<string>;
let coA: string;
let coB: string;
const users: Record<string, User> = {};

beforeEach(async () => {
  store = new FakeDataStore();
  knowledge = new FakeKnowledgeWorld();
  knowledge.clock = () => NOW;
  world = new FakeAssistantWorld(knowledge);
  world.clock = () => NOW;
  usage = new FakeUsageWorld();
  usage.sources.push(() => world.state.usage);
  embedder = new FakeEmbedder();
  provider = new FakeChatProvider();
  coA = store.addCompany({ name: "Alpha Foods" }).id;
  coB = store.addCompany({ name: "Beta Logistics" }).id;
  usage.names.set(coA, "Alpha Foods");
  usage.names.set(coB, "Beta Logistics");
  for (const role of ROLES) {
    users[role] = store.addUser(`${role}@alpha.example`);
    store.addMembership(coA, users[role]!.id, role);
  }
  usage.admins.set(coA, [users.company_admin!.id]);
  users.bAdmin = store.addUser("admin@beta.example");
  store.addMembership(coB, users.bAdmin.id, "company_admin");
  users.owner = store.addUser("owner@owentech.example");
  store.state.platformAdmins.push(users.owner.id);
  usage.platformAdmins.add(users.owner.id);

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
      embedder,
      minSimilarity: 0.3,
    },
    assistant: {
      store: world.store(),
      provider,
      config: { routing: { weakSimilarity: 0.2, longQuestionChars: 400 } },
    },
    usage,
  }));
});

async function api(who: string, method: "get" | "post" | "put", path: string, body?: unknown) {
  const agent = request(app);
  const req = agent[method](`/api/v1${path}`).set("Authorization", `Bearer ${await tokenFor(users[who]!)}`);
  return body === undefined ? req : req.send(body as object);
}

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

async function ask(who = "employee") {
  const c = await api(who, "post", "/conversations", { question: LEAVE_Q });
  expect(c.status).toBe(201);
  return api(who, "post", `/conversations/${c.body.conversation.id}/messages`, {
    content: LEAVE_Q,
    clientMessageId: randomUUID(),
  });
}

const search = (who = "company_admin") =>
  api(who, "post", "/knowledge/search", { query: "annual leave days" });

describe("monthly AI allowance (exit criterion: a tenant at 100% cannot trigger billable calls)", () => {
  it("answers below the allowance", async () => {
    usage.baseline.set(coA, "999.5");
    const res = await ask();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(provider.calls).toHaveLength(1);
  });

  it("refuses an assistant question at 100% with 402 and never calls Voyage or Claude", async () => {
    usage.baseline.set(coA, "1000");
    const before = embedder.calls.length;
    const res = await ask();
    expectError(res, 402, "AI_ALLOWANCE_EXHAUSTED");
    expect(provider.calls).toHaveLength(0);
    expect(embedder.calls.length).toBe(before);
    expect(world.state.usage).toHaveLength(0);
    // The question is kept as failed, so the employee can retry after a top-up.
    const failed = world.state.messages.filter((m) => m.role === "user");
    expect(failed.map((m) => m.status)).toEqual(["failed"]);
  });

  it("refuses above 100% too, and only for the exhausted company", async () => {
    usage.baseline.set(coA, "1000.0001");
    expectError(await ask(), 402, "AI_ALLOWANCE_EXHAUSTED");
    expectError(await search(), 402, "AI_ALLOWANCE_EXHAUSTED");
    // Beta is unaffected.
    const res = await api("bAdmin", "post", "/knowledge/search", { query: "annual leave" });
    expect(res.status).toBe(200);
  });

  it("refuses the admin test search at 100% without calling the embedding provider", async () => {
    usage.baseline.set(coA, "1000");
    const before = embedder.calls.length;
    expectError(await search(), 402, "AI_ALLOWANCE_EXHAUSTED");
    expect(embedder.calls.length).toBe(before);
    expect(usage.events).toHaveLength(0);
  });

  it("lets calls through again once OwenTech adds a paid block", async () => {
    usage.baseline.set(coA, "1000");
    expectError(await ask(), 402, "AI_ALLOWANCE_EXHAUSTED");
    const block = await api("owner", "post", `/platform/companies/${coA}/usage-blocks`, { blocks: 1 });
    expect(block.status, JSON.stringify(block.body)).toBe(201);
    expect(block.body.block).toMatchObject({ units: 1000, priceZar: "599.00", status: "active" });
    const res = await ask();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(provider.calls).toHaveLength(1);
  });

  it("treats a company without a subscription as having no plan features and no allowance", async () => {
    usage.setPlan(coA, { subscriptionStatus: null });
    expectError(
      await api("employee", "post", "/conversations", { question: LEAVE_Q }),
      403,
      "FEATURE_NOT_IN_PLAN",
    );
    const res = await api("employee", "get", "/company/entitlements");
    expect(res.body).toMatchObject({ aiAvailable: false, level: "exhausted" });
  });

  it("meters the test search as a query embedding that counts toward the allowance", async () => {
    const res = await search();
    expect(res.status).toBe(200);
    expect(usage.events).toHaveLength(1);
    expect(usage.events[0]).toMatchObject({
      companyId: coA,
      userId: users.company_admin!.id,
      eventType: "query_embedding",
      provider: "voyage",
      modelId: "fake-embed-1",
    });
    expect(usage.events[0]!.idempotencyKey).toMatch(/^embed-search:[0-9a-f-]{36}$/);
  });
});

describe("80% and 100% warnings", () => {
  it("records each warning once per month and queues one email to company admins", async () => {
    // One answer costs 1,200 in + 150 out on Haiku plus the query embedding; start just below 80%.
    usage.baseline.set(coA, "799.999");
    expect((await ask()).status).toBe(201);
    expect([...usage.alerts]).toEqual([`${coA}:80`]);
    expect(usage.emailJobs).toEqual([
      expect.objectContaining({ companyId: coA, threshold: 80, recipients: [users.company_admin!.id] }),
    ]);

    // Another answer above 80% doesn't repeat it.
    expect((await ask()).status).toBe(201);
    expect(usage.emailJobs).toHaveLength(1);

    // Crossing 100% fires the second warning; the call that crossed it still finished. Each answer here uses
    // about 0.03 units, so start 0.01 below 100% (after what the two answers above used).
    usage.baseline.set(coA, "0");
    usage.baseline.set(coA, (999.99 - Number(usage.usedUnits(coA))).toFixed(4));
    expect((await ask()).status).toBe(201);
    expect(usage.emailJobs.map((j) => j.threshold)).toEqual([80, 100]);
    expectError(await ask(), 402, "AI_ALLOWANCE_EXHAUSTED");
    expect(usage.emailJobs).toHaveLength(2);
  });

  it("still answers when recording the warning fails (it is retried by the next call)", async () => {
    usage.baseline.set(coA, "900");
    usage.failCrossings = true;
    expect((await ask()).status).toBe(201);
    expect(usage.alerts.size).toBe(0);
    usage.failCrossings = false;
    expect((await search()).status).toBe(200);
    expect([...usage.alerts]).toEqual([`${coA}:80`]);
  });
});

describe("units", () => {
  it("are the cost in rand divided by the unit rate, rounded to 4 places", () => {
    expect(unitsForCost("0.117048")).toBe("1.0000");
    expect(unitsForCost("0.017470")).toBe("0.1493"); // a typical Haiku answer ≈ 0.15 units
    expect(unitsForCost("0.349398")).toBe("2.9851"); // a typical Sonnet answer ≈ 3 units
    expect(unitsForCost("0")).toBe("0.0000");
  });
});

describe("plan features", () => {
  it("returns 403 FEATURE_NOT_IN_PLAN for an area the plan doesn't include", async () => {
    usage.setPlan(coA, { features: { assistant: false, knowledge: false, hr_requests: false } });
    expectError(await api("employee", "get", "/conversations"), 403, "FEATURE_NOT_IN_PLAN");
    expectError(await api("company_admin", "get", "/knowledge/documents"), 403, "FEATURE_NOT_IN_PLAN");
    expectError(await search(), 403, "FEATURE_NOT_IN_PLAN");
    expect(embedder.calls.filter((c) => c.kind === "query")).toHaveLength(0);
  });
});

describe("GET /company/entitlements", () => {
  it("tells every member what the plan offers, without numbers", async () => {
    const res = await api("employee", "get", "/company/entitlements");
    expect(res.status).toBe(200);
    expect(entitlementsResponseSchema.strict().parse(res.body)).toEqual({
      features: {
        assistant: true,
        knowledge: true,
        hr_requests: true,
        email_notifications: true,
        usage_dashboard: true,
      },
      aiAvailable: true,
      level: "ok",
    });
    usage.baseline.set(coA, "1000");
    const after = await api("employee", "get", "/company/entitlements");
    expect(after.body).toMatchObject({ aiAvailable: false, level: "exhausted" });
  });
});

describe("GET /company/usage and /company/dashboard", () => {
  it("shows plan, seats and units to company admins and HR managers", async () => {
    usage.baseline.set(coA, "850.12345");
    usage.seats.set(coA, { members: 4, pendingInvites: 2 });
    for (const who of ["company_admin", "hr_manager"]) {
      const res = await api(who, "get", "/company/usage");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const body = companyUsageResponseSchema.parse(res.body);
      expect(body.plan).toMatchObject({ code: "essential", name: "Essential", subscriptionStatus: "trial" });
      expect(body.seats).toEqual({ cap: 50, members: 4, pendingInvites: 2 });
      expect(body.units).toEqual({
        allowance: 1000,
        blockUnits: 0,
        total: 1000,
        used: "850.1235",
        percent: 85,
        level: "warning",
      });
    }
  });

  it("is refused to line managers and employees", async () => {
    for (const who of ["line_manager", "employee"]) {
      expectError(await api(who, "get", "/company/usage"), 403, "FORBIDDEN");
      expectError(await api(who, "get", "/company/dashboard"), 403, "FORBIDDEN");
    }
  });

  it("never shows rand cost to the company", async () => {
    await ask();
    const res = await api("company_admin", "get", "/company/usage");
    expect(JSON.stringify(res.body)).not.toMatch(/cost|zar/i);
  });

  it("returns a dashboard of totals and safe labels only", async () => {
    usage.dashboards.set(coA, {
      activeUsers: 3,
      documentsByStatus: { active: 2, failed: 1 },
      requestsByStatus: { open: 1, resolved: 4 },
      requestsCreated: 5,
      medianFirstResponseHours: 3.5,
      answers: { answered: 7, abstained: 2 },
      abstentionReasons: [{ reason: "not_in_documents", count: 2 }],
      feedback: { helpful: 5, notHelpful: 1 },
      unitsByDay: [{ day: "2026-12-13", units: "1.5" }],
      recentChanges: [
        { action: "document.activated", targetType: "knowledge_document", at: NOW.toISOString() },
      ],
    });
    const res = await api("hr_manager", "get", "/company/dashboard");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = companyDashboardResponseSchema.strict().parse(res.body);
    expect(body.unitsByDay).toEqual([{ day: "2026-12-13", units: "1.5000" }]);
    expect(body.periodStart).toBe(usage.periodStart.toISOString());
  });
});

describe("platform (OwenTech)", () => {
  it("is refused to company users, including company admins", async () => {
    for (const path of ["/platform/usage", "/platform/health", `/platform/companies/${coA}/usage-blocks`]) {
      expectError(await api("company_admin", "get", path), 403, "FORBIDDEN");
    }
    expectError(
      await api("company_admin", "post", `/platform/companies/${coA}/usage-blocks`, { blocks: 1 }),
      403,
      "FORBIDDEN",
    );
    expect(usage.blocks).toHaveLength(0);
  });

  it("lists every company with totals, cost and the 20% guardrail", async () => {
    await ask();
    const res = await api("owner", "get", "/platform/usage");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = platformUsageResponseSchema.parse(res.body);
    expect(body.companies.map((c) => c.name).sort()).toEqual(["Alpha Foods", "Beta Logistics"]);
    const alpha = body.companies.find((c) => c.companyId === coA)!;
    expect(alpha.plan).toMatchObject({ code: "essential", monthlyFeeZar: "2999.00" });
    expect(Number(alpha.units.used)).toBeGreaterThan(0);
    expect(alpha.overGuardrail).toBe(false);
    expect(body.totals.companies).toBe(2);
    // Aggregates only: no conversation text, names of members or emails.
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(LEAVE_Q);
    expect(raw).not.toContain("@alpha.example");
    expect(usage.audit).toContainEqual({ companyId: null, action: "platform.usage_viewed" });
  });

  it("changes a company's plan and validates the body", async () => {
    const ok = await api("owner", "put", `/platform/companies/${coA}/subscription`, {
      planCode: "professional",
      planVersion: 1,
      status: "active",
      seatOverride: null,
      unitOverride: 5000,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(204);
    const res = await api("company_admin", "get", "/company/usage");
    expect(res.body.units.allowance).toBe(5000);

    expectError(
      await api("owner", "put", `/platform/companies/${coA}/subscription`, {
        planCode: "enterprise",
        planVersion: 1,
        status: "active",
        seatOverride: null,
        unitOverride: null,
      }),
      409,
      "CONFLICT",
    );
    expectError(
      await api("owner", "put", `/platform/companies/${coA}/subscription`, { planCode: "essential" }),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("adds, lists and voids usage blocks (1–20 at a time)", async () => {
    expectError(
      await api("owner", "post", `/platform/companies/${coA}/usage-blocks`, { blocks: 21 }),
      400,
      "VALIDATION_FAILED",
    );
    const add = await api("owner", "post", `/platform/companies/${coA}/usage-blocks`, {
      blocks: 2,
      note: "PO 17",
    });
    expect(add.body.block).toMatchObject({ units: 2000, priceZar: "1198.00", note: "PO 17" });
    const list = await api("owner", "get", `/platform/companies/${coA}/usage-blocks`);
    expect(list.body.blocks).toHaveLength(1);
    const voided = await api(
      "owner",
      "post",
      `/platform/companies/${coA}/usage-blocks/${add.body.block.id}/void`,
    );
    expect(voided.status).toBe(204);
    expect(usage.blockUnits(coA)).toBe(0);
    expectError(
      await api("owner", "post", `/platform/companies/${coA}/usage-blocks/${add.body.block.id}/void`),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("reports job health as counts only", async () => {
    const res = await api("owner", "get", "/platform/health");
    expect(res.status).toBe(200);
    expect(platformHealthResponseSchema.strict().parse(res.body).jobs.queued).toBe(0);
  });
});
