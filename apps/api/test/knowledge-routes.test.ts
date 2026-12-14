import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  documentUploadResponseSchema,
  errorEnvelopeSchema,
  knowledgeDocumentSchema,
  listDocumentsResponseSchema,
  type CompanyRole,
} from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";
import { FakeIncidentWorld } from "./support/fake-incidents";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "./support/fake-knowledge";
import { FakeEmbedder } from "./support/fake-embedder";
import { makePdf, policySentences } from "./support/document-fixtures";
import { createLogger } from "../src/lib/logger";
import { createWorker } from "../src/worker/runner";
import { INGESTION_FAILURES } from "../src/knowledge/ingestion/errors";

type User = { id: string; email: string };
const ROLES: CompanyRole[] = ["company_admin", "hr_manager", "line_manager", "employee"];
const PDF = "application/pdf";
const DOCS = "/api/v1/knowledge/documents";

let store: FakeDataStore;
let world: FakeKnowledgeWorld;
let storage: FakeDocumentStorage;
let app: Express;
let tokenFor: (u: User) => Promise<string>;
let coA: ReturnType<FakeDataStore["addCompany"]>;
let coB: ReturnType<FakeDataStore["addCompany"]>;
let clock: Date;
const users: Record<string, User> = {};

const logger = createLogger("silent", "worker-test");
let worker: ReturnType<typeof createWorker>;
let incidents: FakeIncidentWorld;

beforeEach(async () => {
  store = new FakeDataStore();
  world = new FakeKnowledgeWorld();
  storage = new FakeDocumentStorage();
  clock = new Date("2026-12-12T08:00:00Z");
  world.clock = () => clock;
  incidents = new FakeIncidentWorld();
  ({ app, tokenFor } = await buildTestApp(store, {
    knowledge: { store: world.knowledgeStore(), storage, maxUploadBytes: 1024 * 1024 },
    incidents,
  }));
  coA = store.addCompany({ name: "Alpha Foods" });
  coB = store.addCompany({ name: "Beta Logistics" });
  for (const role of ROLES) {
    const u = store.addUser(`${role}@alpha.example`);
    users[role] = u;
    store.addMembership(coA.id, u.id, role);
  }
  users.bAdmin = store.addUser("admin@beta.example");
  store.addMembership(coB.id, users.bAdmin.id, "company_admin");
  worker = createWorker({
    store: world.workerStore(),
    storage,
    embedder: new FakeEmbedder(),
    logger,
    incidents: incidents.recorder(),
    now: () => clock,
    workerId: "test-worker",
    config: {
      pollIntervalMs: 1000,
      leaseSeconds: 300,
      ingestTimeoutMs: 30_000,
      limits: { maxBytes: 1024 * 1024, maxPages: 50, maxChunks: 500 },
    },
  });
});

const as = async (who: string) => `Bearer ${await tokenFor(users[who]!)}`;

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

const newDoc = (extra: Record<string, unknown> = {}) => ({
  title: "Leave policy",
  category: "leave_policy",
  fileName: "leave-policy.pdf",
  mimeType: PDF,
  sizeBytes: 2048,
  ...extra,
});

async function handbookPdf(topic = "annual leave") {
  return makePdf([[{ text: "Leave Policy", size: 18 }, policySentences(3, topic)]]);
}

/** Create → upload → ingest, as the browser does. Returns the document id. */
async function uploadAndIngest(who = "company_admin", file?: Buffer): Promise<string> {
  const created = await request(app)
    .post(DOCS)
    .set("Authorization", await as(who))
    .send(newDoc());
  expect(created.status).toBe(201);
  const { document, upload } = documentUploadResponseSchema.parse(created.body);
  storage.put(upload.path, file ?? (await handbookPdf()));
  const ingest = await request(app)
    .post(`${DOCS}/${document.id}/ingest`)
    .set("Authorization", await as(who));
  expect(ingest.status).toBe(202);
  return document.id;
}

describe("authentication and roles", () => {
  it.each([
    ["get", DOCS],
    ["post", DOCS],
    ["get", `${DOCS}/00000000-0000-4000-8000-000000000000`],
    ["post", `${DOCS}/00000000-0000-4000-8000-000000000000/ingest`],
  ] as const)("%s %s without a token → 401", async (method, path) => {
    expectError(await request(app)[method](path), 401, "UNAUTHENTICATED");
  });

  it.each(["line_manager", "employee"])("%s cannot list or upload (403)", async (who) => {
    expectError(
      await request(app)
        .get(DOCS)
        .set("Authorization", await as(who)),
      403,
      "FORBIDDEN",
    );
    expectError(
      await request(app)
        .post(DOCS)
        .set("Authorization", await as(who))
        .send(newDoc()),
      403,
      "FORBIDDEN",
    );
  });

  it.each(["company_admin", "hr_manager"])("%s can upload and list", async (who) => {
    await uploadAndIngest(who);
    const res = await request(app)
      .get(DOCS)
      .set("Authorization", await as(who));
    expect(res.status).toBe(200);
    expect(listDocumentsResponseSchema.parse(res.body).documents).toHaveLength(1);
  });

  it("a suspended company is blocked", async () => {
    coA.status = "suspended";
    expectError(
      await request(app)
        .get(DOCS)
        .set("Authorization", await as("company_admin")),
      403,
      "COMPANY_SUSPENDED",
    );
  });
});

describe("upload request", () => {
  it("creates version 1 in `uploading` with a server-chosen path and audit row", async () => {
    const res = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc());
    expect(res.status).toBe(201);
    const { document, upload } = documentUploadResponseSchema.parse(res.body);
    expect(document).toMatchObject({ status: "uploading", version: 1, groupId: document.id, chunkCount: 0 });
    expect(upload.path).toMatch(new RegExp(`^${coA.id}/${document.id}/v1/[0-9a-f]{32}\\.pdf$`));
    expect(upload.path).not.toContain("leave-policy");
    expect(upload.bucket).toBe("hr-knowledge-private");
    const audit = world.state.audit.find((a) => a.action === "document.upload_created");
    expect(audit).toMatchObject({ companyId: coA.id, targetId: document.id });
    expect(JSON.stringify(audit)).not.toContain("Leave policy");
  });

  it.each([
    ["a storage path", { storagePath: "other/path.pdf" }],
    ["a status", { status: "active" }],
    ["an unsupported type", { mimeType: "application/msword", fileName: "x.doc" }],
    ["a mismatched extension", { fileName: "leave.docx" }],
    ["a path in the file name", { fileName: "../../etc/passwd.pdf" }],
    ["reversed dates", { effectiveFrom: "2026-12-31", effectiveTo: "2026-01-01" }],
    ["an unknown category", { category: "payroll" }],
  ])("rejects %s (400)", async (_label, extra) => {
    const res = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc(extra));
    expectError(res, 400, "VALIDATION_FAILED");
  });

  it("rejects a declared size over the limit (413)", async () => {
    const res = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc({ sizeBytes: 2 * 1024 * 1024 }));
    expectError(res, 413, "PAYLOAD_TOO_LARGE");
  });

  it("returns 503 and fails the record when storage can't sign the upload", async () => {
    storage.failSigning = true;
    const res = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc());
    expectError(res, 503, "SERVICE_UNAVAILABLE");
    expect(world.state.docs[0]).toMatchObject({ status: "failed", failureCode: "storage_unavailable" });
    expect(incidents.of("storage.unavailable")).toEqual([
      expect.objectContaining({ correlationId: res.body.error.requestId }),
    ]);
  });

  it("limits uploads per company", async () => {
    ({ app, tokenFor } = await buildTestApp(store, {
      knowledge: { store: world.knowledgeStore(), storage },
      rateLimits: { uploadsPerCompany: { limit: 2, windowMs: 60_000 } },
    }));
    const auth = await as("company_admin");
    for (let i = 0; i < 2; i++)
      expect((await request(app).post(DOCS).set("Authorization", auth).send(newDoc())).status).toBe(201);
    expectError(await request(app).post(DOCS).set("Authorization", auth).send(newDoc()), 429, "RATE_LIMITED");
  });
});

describe("ingestion request", () => {
  it("409 until the file is uploaded", async () => {
    const created = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc());
    const res = await request(app)
      .post(`${DOCS}/${created.body.document.id}/ingest`)
      .set("Authorization", await as("company_admin"));
    expectError(res, 409, "CONFLICT");
  });

  it("queues exactly one job, and repeating is harmless", async () => {
    const id = await uploadAndIngest();
    const again = await request(app)
      .post(`${DOCS}/${id}/ingest`)
      .set("Authorization", await as("company_admin"));
    expect(again.status).toBe(202);
    expect(knowledgeDocumentSchema.parse(again.body).status).toBe("queued");
    expect(world.state.jobs.filter((j) => j.payload.documentId === id)).toHaveLength(1);
  });

  it("503 when storage can't be checked", async () => {
    const created = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc());
    storage.failStat = true;
    const res = await request(app)
      .post(`${DOCS}/${created.body.document.id}/ingest`)
      .set("Authorization", await as("company_admin"));
    expectError(res, 503, "SERVICE_UNAVAILABLE");
  });

  it("rejects a body (nothing may be passed in)", async () => {
    const created = await request(app)
      .post(DOCS)
      .set("Authorization", await as("company_admin"))
      .send(newDoc());
    const res = await request(app)
      .post(`${DOCS}/${created.body.document.id}/ingest`)
      .set("Authorization", await as("company_admin"))
      .send({ storagePath: "x" });
    expectError(res, 400, "VALIDATION_FAILED");
  });
});

describe("worker", () => {
  it("activates a valid document with chunks and an audit row", async () => {
    const id = await uploadAndIngest();
    expect(await worker.tick()).toBe("activated");
    const res = await request(app)
      .get(`${DOCS}/${id}`)
      .set("Authorization", await as("hr_manager"));
    const doc = knowledgeDocumentSchema.parse(res.body);
    expect(doc).toMatchObject({ status: "active", pageCount: 1, failureReason: null });
    expect(doc.chunkCount).toBeGreaterThan(0);
    expect(world.jobFor(id)?.status).toBe("succeeded");
    const audit = world.state.audit.find((a) => a.action === "document.activated");
    expect(audit).toMatchObject({ companyId: coA.id, actorUserId: null, targetId: id });
    expect(await worker.tick()).toBeNull(); // queue empty
  });

  it("M7: meters the document embedding once, for the company, with no user", async () => {
    const id = await uploadAndIngest();
    expect(await worker.tick()).toBe("activated");
    const job = world.jobFor(id)!;
    expect(world.usageEvents).toEqual([
      expect.objectContaining({
        companyId: coA.id,
        eventType: "document_embedding",
        provider: "voyage",
        modelId: "fake-embed-1",
        outputTokens: 0,
        idempotencyKey: `doc-embed:${job.id}`,
      }),
    ]);
    expect(world.usageEvents[0]!.inputTokens).toBeGreaterThan(0);
    expect(world.usageEvents[0]!.costZar).toMatch(/^\d+\.\d{6}$/);
  });

  it("M7: still activates the document when the embedding model has no price row (logged, not metered)", async () => {
    world.prices = world.prices.filter((p) => p.provider !== "voyage");
    const id = await uploadAndIngest();
    expect(await worker.tick()).toBe("activated");
    expect(world.jobFor(id)?.status).toBe("succeeded");
    expect(world.usageEvents).toHaveLength(0);
  });

  it("fails a bad file with the admin-readable reason", async () => {
    const id = await uploadAndIngest("company_admin", Buffer.from("MZ not a pdf at all"));
    expect(await worker.tick()).toBe("failed");
    const res = await request(app)
      .get(`${DOCS}/${id}`)
      .set("Authorization", await as("company_admin"));
    expect(res.body).toMatchObject({
      status: "failed",
      failureReason: INGESTION_FAILURES.type_mismatch,
      chunkCount: 0,
    });
    expect(world.jobFor(id)?.status).toBe("failed");
  });

  it("retries transient storage errors with backoff, then succeeds", async () => {
    const id = await uploadAndIngest();
    storage.transientDownloadFailures = 1;
    expect(await worker.tick()).toBe("retry_scheduled");
    expect(world.doc(id)?.status).toBe("queued");
    expect(await worker.tick()).toBeNull(); // not due yet
    clock = new Date(clock.getTime() + 31_000);
    expect(await worker.tick()).toBe("activated");
  });

  it("dead-letters after the last attempt and fails the document", async () => {
    const id = await uploadAndIngest();
    storage.transientDownloadFailures = 10;
    expect(await worker.tick()).toBe("retry_scheduled");
    clock = new Date(clock.getTime() + 31_000);
    expect(await worker.tick()).toBe("retry_scheduled");
    clock = new Date(clock.getTime() + 121_000);
    expect(await worker.tick()).toBe("dead");
    expect(world.jobFor(id)).toMatchObject({ status: "dead", attempts: 3 });
    expect(world.doc(id)).toMatchObject({ status: "failed", failureCode: "retries_exhausted" });
    // M8: a dead-lettered job is reported once (retries before it are not).
    expect(incidents.recorded).toEqual([
      expect.objectContaining({ eventType: "ai.embedding_job_dead", detailCode: "document.ingest" }),
    ]);
  });

  it("recovers a job whose worker crashed (lease expiry), and dead-letters on the final attempt", async () => {
    const id = await uploadAndIngest();
    const job = world.jobFor(id)!;
    // Simulate a worker that claimed the job on its final attempt and died.
    Object.assign(job, {
      status: "running",
      attempts: 3,
      lockedBy: "crashed",
      lockedUntil: new Date(clock.getTime() - 1),
    });
    world.doc(id)!.status = "processing";
    expect(await worker.tick()).toBe("dead");
    expect(world.doc(id)?.failureCode).toBe("retries_exhausted");
  });

  it("does not finish a job whose lease another worker took over", async () => {
    const id = await uploadAndIngest();
    const slow = createWorker({
      store: world.workerStore(),
      storage,
      embedder: new FakeEmbedder(),
      logger,
      now: () => clock,
      workerId: "slow",
      config: {
        pollIntervalMs: 1000,
        leaseSeconds: 300,
        ingestTimeoutMs: 30_000,
        limits: { maxBytes: 1 << 20, maxPages: 50, maxChunks: 500 },
      },
      process: async (...args) => {
        // While "slow" is processing, its lease expires and the job is re-assigned.
        world.jobFor(id)!.lockedBy = "someone-else";
        const { processDocument } = await import("../src/knowledge/ingestion/extract");
        return processDocument(...args);
      },
    });
    expect(await slow.tick()).toBe("lease_lost");
    expect(world.doc(id)?.status).toBe("processing"); // rolled back: not active
    expect(world.chunksOf(id)).toHaveLength(0);
  });

  it("waits while the company is suspended", async () => {
    await uploadAndIngest();
    world.suspendedCompanies.add(coA.id);
    expect(await worker.tick()).toBeNull();
  });
});

describe("versions", () => {
  it("409 while a version is still queued", async () => {
    const id = await uploadAndIngest();
    const res = await request(app)
      .post(`${DOCS}/${id}/versions`)
      .set("Authorization", await as("company_admin"))
      .send({ fileName: "v2.pdf", mimeType: PDF, sizeBytes: 1000 });
    expectError(res, 409, "CONFLICT");
  });

  it("a new active version archives the old one and removes its chunks atomically", async () => {
    const v1 = await uploadAndIngest();
    await worker.tick();
    const v1Chunks = world.chunksOf(v1).length;
    expect(v1Chunks).toBeGreaterThan(0);

    const created = await request(app)
      .post(`${DOCS}/${v1}/versions`)
      .set("Authorization", await as("hr_manager"))
      .send({ fileName: "leave-v2.pdf", mimeType: PDF, sizeBytes: 3000 });
    expect(created.status).toBe(201);
    const { document: v2, upload } = documentUploadResponseSchema.parse(created.body);
    expect(v2).toMatchObject({ version: 2, groupId: v1, title: "Leave policy", status: "uploading" });
    expect(upload.path).toMatch(new RegExp(`^${coA.id}/${v2.id}/v2/`));

    // While v2 is in flight, v1 stays live.
    storage.put(upload.path, await handbookPdf("revised leave"));
    await request(app)
      .post(`${DOCS}/${v2.id}/ingest`)
      .set("Authorization", await as("hr_manager"));
    expect(world.doc(v1)?.status).toBe("active");

    expect(await worker.tick()).toBe("activated");
    expect(world.doc(v1)).toMatchObject({ status: "archived" });
    expect(world.chunksOf(v1)).toHaveLength(0);
    expect(world.doc(v2.id)?.status).toBe("active");
    expect(world.state.docs.filter((d) => d.status === "active")).toHaveLength(1);
  });

  it("replaces an abandoned upload", async () => {
    const v1 = await uploadAndIngest();
    await worker.tick();
    const auth = await as("company_admin");
    const body = { fileName: "v.pdf", mimeType: PDF, sizeBytes: 1000 };
    const v2 = (await request(app).post(`${DOCS}/${v1}/versions`).set("Authorization", auth).send(body)).body
      .document;
    const v3 = await request(app).post(`${DOCS}/${v1}/versions`).set("Authorization", auth).send(body);
    expect(v3.status).toBe(201);
    expect(v3.body.document.version).toBe(3);
    expect(world.doc(v2.id)).toMatchObject({ status: "failed", failureCode: "replaced_before_upload" });
  });
});

describe("edit and archive", () => {
  it("edits the title and category", async () => {
    const id = await uploadAndIngest();
    const res = await request(app)
      .patch(`${DOCS}/${id}`)
      .set("Authorization", await as("hr_manager"))
      .send({ title: "Leave policy 2027", category: "employee_handbook" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: "Leave policy 2027", category: "employee_handbook" });
    expect(world.state.audit.at(-1)).toMatchObject({
      action: "document.updated",
      metadataJson: { fields: ["category", "title"] },
    });
  });

  it.each([{}, { status: "active" }, { effectiveFrom: "2027-02-01", effectiveTo: "2027-01-01" }])(
    "rejects an invalid patch %j",
    async (body) => {
      const id = await uploadAndIngest();
      expectError(
        await request(app)
          .patch(`${DOCS}/${id}`)
          .set("Authorization", await as("company_admin"))
          .send(body),
        400,
        "VALIDATION_FAILED",
      );
    },
  );

  it("archive removes every version from the list, deletes chunks and cancels queued jobs", async () => {
    const v1 = await uploadAndIngest();
    await worker.tick();
    const auth = await as("company_admin");
    const created = await request(app)
      .post(`${DOCS}/${v1}/versions`)
      .set("Authorization", auth)
      .send({ fileName: "v2.pdf", mimeType: PDF, sizeBytes: 1000 });
    storage.put(created.body.upload.path, await handbookPdf());
    await request(app).post(`${DOCS}/${created.body.document.id}/ingest`).set("Authorization", auth);

    expect((await request(app).delete(`${DOCS}/${v1}`).set("Authorization", auth)).status).toBe(204);
    expect(
      listDocumentsResponseSchema.parse((await request(app).get(DOCS).set("Authorization", auth)).body)
        .documents,
    ).toHaveLength(0);
    const all = (await request(app).get(`${DOCS}?includeArchived=true`).set("Authorization", auth)).body
      .documents;
    expect(all.map((d: { status: string }) => d.status)).toEqual(["archived", "archived"]);
    expect(world.state.chunks).toHaveLength(0);
    expect(world.jobFor(created.body.document.id)?.status).toBe("cancelled");
    expect(await worker.tick()).toBeNull();
    // Archiving again is a no-op; archived documents can't be edited or re-ingested.
    expect((await request(app).delete(`${DOCS}/${v1}`).set("Authorization", auth)).status).toBe(204);
    expectError(
      await request(app).patch(`${DOCS}/${v1}`).set("Authorization", auth).send({ title: "New" }),
      409,
      "CONFLICT",
    );
    expectError(await request(app).post(`${DOCS}/${v1}/ingest`).set("Authorization", auth), 409, "CONFLICT");
  });

  it("a document archived while processing is discarded by the worker", async () => {
    const id = await uploadAndIngest();
    const racing = createWorker({
      store: world.workerStore(),
      storage,
      embedder: new FakeEmbedder(),
      logger,
      now: () => clock,
      workerId: "racing",
      config: {
        pollIntervalMs: 1000,
        leaseSeconds: 300,
        ingestTimeoutMs: 30_000,
        limits: { maxBytes: 1 << 20, maxPages: 50, maxChunks: 500 },
      },
      process: async (...args) => {
        await request(app)
          .delete(`${DOCS}/${id}`)
          .set("Authorization", await as("company_admin"));
        const { processDocument } = await import("../src/knowledge/ingestion/extract");
        return processDocument(...args);
      },
    });
    expect(await racing.tick()).toBe("skipped");
    expect(world.doc(id)?.status).toBe("archived");
    expect(world.chunksOf(id)).toHaveLength(0);
  });
});

describe("cross-tenant access (in-memory)", () => {
  it("Company B's admin can't see, change, ingest, version or archive A's document (404)", async () => {
    const id = await uploadAndIngest();
    const b = await as("bAdmin");
    expect(
      listDocumentsResponseSchema.parse((await request(app).get(DOCS).set("Authorization", b)).body)
        .documents,
    ).toHaveLength(0);
    expectError(await request(app).get(`${DOCS}/${id}`).set("Authorization", b), 404, "RESOURCE_NOT_FOUND");
    expectError(
      await request(app).patch(`${DOCS}/${id}`).set("Authorization", b).send({ title: "Pwned" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app).post(`${DOCS}/${id}/ingest`).set("Authorization", b),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app)
        .post(`${DOCS}/${id}/versions`)
        .set("Authorization", b)
        .send({ fileName: "x.pdf", mimeType: PDF, sizeBytes: 10 }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app).delete(`${DOCS}/${id}`).set("Authorization", b),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(world.doc(id)).toMatchObject({ title: "Leave policy", status: "queued" });
  });

  it("A's admin naming Company B in header, query or body is rejected (403)", async () => {
    const a = await as("company_admin");
    expectError(
      await request(app).get(DOCS).set("Authorization", a).set("x-company-id", coB.id),
      403,
      "TENANT_MISMATCH",
    );
    expectError(
      await request(app).get(`${DOCS}?company_id=${coB.id}`).set("Authorization", a),
      403,
      "TENANT_MISMATCH",
    );
    expectError(
      await request(app)
        .post(DOCS)
        .set("Authorization", a)
        .send(newDoc({ companyId: coB.id })),
      403,
      "TENANT_MISMATCH",
    );
    expect(world.state.docs).toHaveLength(0);
  });

  it("non-UUID ids are 404, not errors", async () => {
    expectError(
      await request(app)
        .get(`${DOCS}/not-a-uuid`)
        .set("Authorization", await as("company_admin")),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });
});
