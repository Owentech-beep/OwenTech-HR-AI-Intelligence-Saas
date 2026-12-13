import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { errorEnvelopeSchema, knowledgeSearchResponseSchema, type CompanyRole } from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "./support/fake-knowledge";
import { FakeEmbedder, badRequest, fakeVector, unavailable } from "./support/fake-embedder";
import { testWorker, uploadSyntheticPolicy } from "./support/knowledge-flow";
import { EMBED_JOB_TYPE } from "../src/knowledge/types";
import { INGESTION_FAILURES } from "../src/knowledge/ingestion/errors";

/**
 * M4: embeddings in the worker (ingest + backfill) and the tenant-filtered search route, over the in-memory
 * store (the SQL itself is covered by test/integration/knowledge.int.test.ts on the dev database).
 */
type User = { id: string; email: string };
const ROLES: CompanyRole[] = ["company_admin", "hr_manager", "line_manager", "employee"];
const SEARCH = "/api/v1/knowledge/search";

let store: FakeDataStore;
let world: FakeKnowledgeWorld;
let storage: FakeDocumentStorage;
let embedder: FakeEmbedder;
let app: Express;
let tokenFor: (u: User) => Promise<string>;
let coA: string;
let coB: string;
const users: Record<string, User> = {};

/** 00:30 on 12 December in South Africa, while it is still 11 December in UTC. */
const NOW = new Date("2026-12-11T22:30:00Z");

async function build(opts: { embedder?: FakeEmbedder | null; searchesPerHour?: number } = {}) {
  ({ app, tokenFor } = await buildTestApp(store, {
    now: () => NOW,
    knowledge: {
      store: world.knowledgeStore(),
      storage,
      ...(opts.embedder === null ? {} : { embedder: opts.embedder ?? embedder }),
      minSimilarity: 0.3,
    },
    ...(opts.searchesPerHour
      ? { rateLimits: { searchesPerCompany: { limit: opts.searchesPerHour, windowMs: 3_600_000 } } }
      : {}),
  }));
}

beforeEach(async () => {
  store = new FakeDataStore();
  world = new FakeKnowledgeWorld();
  storage = new FakeDocumentStorage();
  embedder = new FakeEmbedder();
  world.clock = () => NOW;
  coA = store.addCompany({ name: "Alpha Foods" }).id;
  coB = store.addCompany({ name: "Beta Logistics" }).id;
  for (const role of ROLES) {
    users[role] = store.addUser(`${role}@alpha.example`);
    store.addMembership(coA, users[role]!.id, role);
  }
  users.bAdmin = store.addUser("admin@beta.example");
  store.addMembership(coB, users.bAdmin.id, "company_admin");
  await build();
});

const as = async (who: string) => `Bearer ${await tokenFor(users[who]!)}`;
const search = async (who: string, body: Record<string, unknown>) =>
  request(app)
    .post(SEARCH)
    .set("Authorization", await as(who))
    .send(body);

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

const LEAVE = "Employees earn fifteen days of paid annual leave each year, requested through the HR portal.";
const HOURS = "Normal working hours are eight to five, Monday to Friday, with a lunch break.";

function seed(
  companyId: string,
  extra: Parameters<FakeKnowledgeWorld["seedActiveDocument"]>[1] = { chunks: [] },
) {
  return world.seedActiveDocument(companyId, {
    embed: fakeVector,
    ...extra,
    chunks: extra.chunks.length
      ? extra.chunks
      : [{ text: LEAVE, sectionTitle: "Annual leave" }, { text: HOURS }],
  });
}

// ── Worker ────────────────────────────────────────────────────────────────────

describe("worker embeddings", () => {
  it("stores every chunk with its embedding and model before the document becomes active", async () => {
    const id = await uploadSyntheticPolicy(app, await as("company_admin"), storage, "Leave policy");
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("activated");

    const chunks = world.chunksOf(id);
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(c.embedding).toHaveLength(1024);
      expect(c.embeddingModel).toBe("fake-embed-1");
    }
    expect(embedder.calls).toEqual([{ kind: "documents", count: chunks.length }]);
    const audit = world.state.audit.find((a) => a.action === "document.activated");
    expect(audit?.metadataJson).toMatchObject({ embeddingModel: "fake-embed-1" });
  });

  it("an embedding outage keeps the document out of search and retries later", async () => {
    const id = await uploadSyntheticPolicy(app, await as("company_admin"), storage, "Leave policy");
    embedder.failNext(unavailable());
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("retry_scheduled");

    expect(world.doc(id)?.status).toBe("queued");
    expect(world.chunksOf(id)).toHaveLength(0);
    expect(world.jobFor(id)?.lastErrorCode).toBe("embedding_unavailable");
  });

  it("after the last attempt the document fails with the embedding reason", async () => {
    const id = await uploadSyntheticPolicy(app, await as("company_admin"), storage, "Leave policy");
    const job = world.jobFor(id)!;
    job.attempts = job.maxAttempts - 1;
    embedder.failNext(unavailable());
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("dead");

    expect(world.doc(id)).toMatchObject({
      status: "failed",
      failureCode: "embedding_unavailable",
      failureReason: INGESTION_FAILURES.embedding_unavailable,
    });
    expect(world.chunksOf(id)).toHaveLength(0);
  });

  it("a request the provider rejects fails the document at once", async () => {
    const id = await uploadSyntheticPolicy(app, await as("company_admin"), storage, "Leave policy");
    embedder.failNext(badRequest());
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("failed");
    expect(world.doc(id)?.failureCode).toBe("embedding_unavailable");
  });
});

describe("backfill job (document.embed)", () => {
  it("embeds an active document's chunks in place without changing its status", async () => {
    const id = world.seedActiveDocument(coA, { chunks: [{ text: LEAVE }, { text: HOURS }] });
    world.queueJob(coA, EMBED_JOB_TYPE, id);
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("embedded");

    expect(world.doc(id)?.status).toBe("active");
    expect(world.chunksOf(id).every((c) => c.embedding?.length === 1024 && c.embeddingModel)).toBe(true);
    expect(world.state.audit.find((a) => a.action === "document.embedded")?.metadataJson).toMatchObject({
      chunkCount: 2,
      embeddingModel: "fake-embed-1",
    });
  });

  it("re-embeds only chunks from another model", async () => {
    const id = world.seedActiveDocument(coA, {
      chunks: [{ text: LEAVE }, { text: HOURS }],
      embed: fakeVector,
      model: "old-model",
    });
    world.chunksOf(id)[0]!.embeddingModel = "fake-embed-1";
    world.queueJob(coA, EMBED_JOB_TYPE, id);
    await testWorker(world.workerStore(), storage, "w", embedder).tick();
    expect(embedder.calls).toEqual([{ kind: "documents", count: 1 }]);
  });

  it("is cancelled when the document is no longer active", async () => {
    const id = world.seedActiveDocument(coA, { chunks: [{ text: LEAVE }], status: "archived" });
    const job = world.queueJob(coA, EMBED_JOB_TYPE, id);
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("skipped");
    expect(world.state.jobs.find((j) => j.id === job)?.status).toBe("cancelled");
    expect(embedder.calls).toHaveLength(0);
  });

  it("retries on an outage, leaving the document active", async () => {
    const id = world.seedActiveDocument(coA, { chunks: [{ text: LEAVE }] });
    const job = world.queueJob(coA, EMBED_JOB_TYPE, id);
    embedder.failNext(unavailable());
    expect(await testWorker(world.workerStore(), storage, "w", embedder).tick()).toBe("retry_scheduled");
    expect(world.doc(id)?.status).toBe("active");
    expect(world.state.jobs.find((j) => j.id === job)?.status).toBe("queued");
  });
});

// ── Search route ──────────────────────────────────────────────────────────────

describe("POST /knowledge/search: access", () => {
  it("needs a token", async () => {
    expectError(await request(app).post(SEARCH).send({ query: "annual leave" }), 401, "UNAUTHENTICATED");
  });

  it.each(["line_manager", "employee"])("%s cannot search (403)", async (who) => {
    expectError(await search(who, { query: "annual leave" }), 403, "FORBIDDEN");
    expect(embedder.calls).toHaveLength(0);
  });

  it.each(["company_admin", "hr_manager"])("%s can search", async (who) => {
    seed(coA);
    const res = await search(who, { query: "How many days of annual leave?" });
    expect(res.status).toBe(200);
    expect(knowledgeSearchResponseSchema.parse(res.body).results.length).toBeGreaterThan(0);
  });

  it.each([
    [{ query: "a" }],
    [{ query: "x".repeat(501) }],
    [{ query: "annual leave", limit: 50 }],
    [{ query: "annual leave", category: "payroll" }],
    [{}],
  ])("rejects %j (400)", async (body) => {
    expectError(await search("company_admin", body), 400, "VALIDATION_FAILED");
    expect(embedder.calls).toHaveLength(0);
  });

  it("never takes a company from the body: own id → 400 (strict body), another company's → 403", async () => {
    expectError(
      await search("company_admin", { query: "annual leave", companyId: coA }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await search("company_admin", { query: "annual leave", companyId: coB }),
      403,
      "TENANT_MISMATCH",
    );
    expect(embedder.calls).toHaveLength(0);
  });

  it("answers 503 when no embedding provider is configured", async () => {
    await build({ embedder: null });
    seed(coA);
    expectError(await search("company_admin", { query: "annual leave" }), 503, "SERVICE_UNAVAILABLE");
  });

  it("answers 503 when the provider is down", async () => {
    seed(coA);
    embedder.failNext(unavailable());
    expectError(await search("company_admin", { query: "annual leave" }), 503, "SERVICE_UNAVAILABLE");
  });

  it("limits searches per company", async () => {
    await build({ searchesPerHour: 2 });
    seed(coA);
    expect((await search("company_admin", { query: "annual leave" })).status).toBe(200);
    expect((await search("hr_manager", { query: "annual leave" })).status).toBe(200);
    expectError(await search("company_admin", { query: "annual leave" }), 429, "RATE_LIMITED");
    // Another company has its own budget.
    expect((await search("bAdmin", { query: "annual leave" })).status).toBe(200);
  });
});

describe("POST /knowledge/search: results", () => {
  const results = async (who: string, body: Record<string, unknown>) => {
    const res = await search(who, body);
    expect(res.status).toBe(200);
    return knowledgeSearchResponseSchema.parse(res.body);
  };

  it("ranks the relevant passage first and reports page, section and score", async () => {
    const docId = seed(coA, {
      title: "Staff handbook",
      chunks: [{ text: HOURS }, { text: LEAVE, sectionTitle: "Annual leave", pageNumber: 3 }],
    });
    const r = await results("company_admin", { query: "How many days of paid annual leave each year?" });
    expect(r.threshold).toBe(0.3);
    expect(r.results[0]).toMatchObject({
      documentId: docId,
      documentTitle: "Staff handbook",
      sectionTitle: "Annual leave",
      pageNumber: 3,
      keywordMatch: true,
    });
    expect(r.results[0]!.similarity).toBeGreaterThanOrEqual(0.3);
    expect(r.results[0]!.similarity).toBeLessThanOrEqual(1);
  });

  it("returns only the asking company's passages, even when another company's text is identical", async () => {
    const mine = seed(coA);
    const theirs = seed(coB);
    const a = await results("company_admin", { query: "annual leave days" });
    const b = await results("bAdmin", { query: "annual leave days" });
    expect(a.results.length).toBeGreaterThan(0);
    expect(a.results.every((x) => x.documentId === mine)).toBe(true);
    expect(b.results.every((x) => x.documentId === theirs)).toBe(true);
  });

  it.each(["archived", "failed", "processing", "queued", "uploading"] as const)(
    "never returns %s documents",
    async (status) => {
      seed(coA, { status, chunks: [] });
      expect((await results("company_admin", { query: "annual leave days" })).results).toEqual([]);
    },
  );

  it("skips documents not yet in effect or expired (South African date)", async () => {
    seed(coA, { effectiveFrom: "2027-01-01", chunks: [] });
    seed(coA, { effectiveTo: "2026-12-11", chunks: [] });
    const current = seed(coA, { effectiveFrom: "2026-12-12", effectiveTo: "2026-12-12", chunks: [] });
    const r = await results("company_admin", { query: "annual leave days" });
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.every((x) => x.documentId === current)).toBe(true);
  });

  it("skips chunks that have no embedding yet", async () => {
    world.seedActiveDocument(coA, { chunks: [{ text: LEAVE }] }); // no embed
    expect((await results("company_admin", { query: "annual leave days" })).results).toEqual([]);
  });

  it("filters by category", async () => {
    seed(coA, { category: "leave_policy", chunks: [] });
    const handbook = seed(coA, { category: "employee_handbook", chunks: [] });
    const r = await results("company_admin", { query: "annual leave days", category: "employee_handbook" });
    expect(r.results.every((x) => x.documentId === handbook)).toBe(true);
  });

  it("returns nothing when no passage reaches the threshold", async () => {
    seed(coA);
    const r = await results("company_admin", { query: "Who won the rugby world cup final?" });
    expect(r.results).toEqual([]);
  });

  it("respects the limit and shortens long passages", async () => {
    const long = `${LEAVE} ${"More detail about annual leave rules applies here. ".repeat(40)}`;
    seed(coA, { chunks: Array.from({ length: 6 }, () => ({ text: long })) });
    const r = await results("company_admin", { query: "annual leave rules", limit: 2 });
    expect(r.results).toHaveLength(2);
    expect(r.results[0]!.snippet.length).toBeLessThanOrEqual(601);
    expect(r.results[0]!.snippet.endsWith("…")).toBe(true);
  });

  it("does not audit or keep the query", async () => {
    seed(coA);
    const before = world.state.audit.length + store.state.audit.length;
    await results("company_admin", { query: "private question about my sick note" });
    expect(world.state.audit.length + store.state.audit.length).toBe(before);
    expect(JSON.stringify(world.state)).not.toContain("sick note");
  });

  it("embeds the question once per search", async () => {
    seed(coA);
    await results("company_admin", { query: "annual leave" });
    expect(embedder.calls).toEqual([{ kind: "query", count: 1 }]);
  });
});

it("a freshly uploaded policy becomes searchable end to end", async () => {
  const id = await uploadSyntheticPolicy(app, await as("company_admin"), storage, "Leave policy");
  await testWorker(world.workerStore(), storage, "w", embedder).tick();
  const res = await search("company_admin", { query: "annual leave policy" });
  expect(res.status).toBe(200);
  expect(knowledgeSearchResponseSchema.parse(res.body).results[0]?.documentId).toBe(id);
});
