import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  createHrRequestResponseSchema,
  errorEnvelopeSchema,
  hrRequestDetailSchema,
  listHrRequestsResponseSchema,
  sendMessageResponseSchema,
  type CompanyRole,
} from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "./support/fake-knowledge";
import { FakeEmbedder } from "./support/fake-embedder";
import { FakeAssistantWorld, FakeChatProvider } from "./support/fake-assistant";
import { FakeRequestWorld } from "./support/fake-requests";
import { createWorker } from "../src/worker/runner";
import { createLogger } from "../src/lib/logger";
import { EmailError, type EmailMessage, type EmailSender } from "../src/notifications/email";
import { NOTIFY_EMAIL_JOB_TYPE } from "../src/requests/notifications";
import type { RateLimitSettings } from "../src/middleware/rate-limit";

/**
 * M6: HR requests over in-memory stores that mirror migration 0015 / policy 0005 (the SQL itself is covered by
 * test/integration/requests.int.test.ts). Includes the milestone's exit journey: an unsupported question →
 * abstention → request → HR resolves → the employee sees it resolved, with emails queued and sent.
 */
type User = { id: string; email: string };
const ROLES: CompanyRole[] = ["company_admin", "hr_manager", "line_manager", "employee"];
const START = new Date("2026-12-14T08:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let clock: Date;
let store: FakeDataStore;
let knowledge: FakeKnowledgeWorld;
let assistant: FakeAssistantWorld;
let world: FakeRequestWorld;
let app: Express;
let tokenFor: (u: User) => Promise<string>;
let coA: string;
let coB: string;
const users: Record<string, User> = {};

async function build(opts: { rateLimits?: Partial<RateLimitSettings> } = {}) {
  ({ app, tokenFor } = await buildTestApp(store, {
    now: () => clock,
    rateLimits: opts.rateLimits,
    knowledge: {
      store: knowledge.knowledgeStore(),
      storage: new FakeDocumentStorage(),
      embedder: new FakeEmbedder(),
      minSimilarity: 0.3,
    },
    assistant: { store: assistant.store(), provider: new FakeChatProvider() },
    requests: { store: world.store() },
  }));
}

beforeEach(async () => {
  clock = START;
  store = new FakeDataStore();
  knowledge = new FakeKnowledgeWorld();
  knowledge.clock = () => clock;
  assistant = new FakeAssistantWorld(knowledge);
  assistant.clock = () => clock;
  world = new FakeRequestWorld(store, assistant, knowledge);
  world.clock = () => clock;
  coA = store.addCompany({ name: "Alpha Foods" }).id;
  coB = store.addCompany({ name: "Beta Logistics" }).id;
  for (const role of ROLES) {
    users[role] = store.addUser(`${role}@alpha.example`, role === "hr_manager" ? "Hlengiwe HR" : null);
    store.addMembership(coA, users[role]!.id, role);
    knowledge.addActiveMember(coA, users[role]!.id, users[role]!.email);
  }
  users.employee2 = store.addUser("employee2@alpha.example");
  store.addMembership(coA, users.employee2.id, "employee");
  users.bAdmin = store.addUser("admin@beta.example");
  store.addMembership(coB, users.bAdmin.id, "company_admin");
  await build();
});

const auth = async (who: string) => `Bearer ${await tokenFor(users[who]!)}`;

async function api(who: string, method: "get" | "post" | "patch", path: string, body?: unknown) {
  const agent = request(app);
  const req = agent[method](`/api/v1${path}`).set("Authorization", await auth(who));
  return body === undefined ? req : req.send(body as object);
}

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

async function raise(who = "employee", body: Record<string, unknown> = {}) {
  const res = await api(who, "post", "/hr-requests", {
    subject: "Leave balance question",
    description: "How many leave days do I have left this cycle?",
    category: "leave",
    ...body,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return createHrRequestResponseSchema.parse(res.body).request;
}

const notifyJobs = () => knowledge.state.jobs.filter((j) => j.type === NOTIFY_EMAIL_JOB_TYPE);

/** An abstained assistant answer in `who`'s own conversation (as M5 stores it). */
function seedAbstention(who = "employee", outcome: "abstained" | "answered" = "abstained") {
  const conversationId = randomUUID();
  const userMessageId = randomUUID();
  const id = randomUUID();
  assistant.state.conversations.push({
    id: conversationId,
    companyId: coA,
    userId: users[who]!.id,
    title: "Can I buy extra leave days?",
    status: "active",
    lastMessageAt: clock,
    createdAt: clock,
  });
  const base = {
    companyId: coA,
    conversationId,
    clientMessageId: null,
    replyToId: null,
    status: "complete" as const,
    outcome: null,
    abstainReason: null,
    suggestHrContact: false,
    modelId: null,
    route: null,
    routeReason: null,
    promptVersion: null,
    inputTokens: null,
    outputTokens: null,
    latencyMs: null,
    createdAt: clock,
  };
  assistant.state.messages.push(
    {
      ...base,
      id: userMessageId,
      userId: users[who]!.id,
      role: "user",
      content: "Can I buy extra leave days?",
    },
    {
      ...base,
      id,
      userId: null,
      role: "assistant",
      content: "I couldn't find this in your company's HR documents.",
      replyToId: userMessageId,
      outcome,
      abstainReason: outcome === "abstained" ? "no_evidence" : null,
      suggestHrContact: outcome === "abstained",
    },
  );
  return { id, conversationId };
}

describe("creating requests", () => {
  it("lets every role raise a request, numbered per company", async () => {
    const first = await raise("employee");
    const second = await raise("line_manager");
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(first).toMatchObject({
      status: "open",
      priority: "normal",
      source: "employee_portal",
      assignee: null,
    });
    expect(first.requester.name).toBe("employee@alpha.example");
    const b = await raise("bAdmin");
    expect(b.number).toBe(1);
    expect(store.state.audit.filter((a) => a.action === "hr_request.created")).toHaveLength(3);
  });

  it("rejects ID numbers and unknown fields", async () => {
    expectError(
      await api("employee", "post", "/hr-requests", {
        subject: "My details",
        description: "My ID is 8001015009087",
        category: "other",
      }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await api("employee", "post", "/hr-requests", {
        subject: "Leave",
        description: "",
        category: "leave",
        status: "resolved",
      }),
      400,
      "VALIDATION_FAILED",
    );
    expect(world.state.requests).toHaveLength(0);
  });

  it("links a request to the employee's own abstention, once", async () => {
    const abst = seedAbstention("employee");
    const created = await raise("employee", { sourceMessageId: abst.id });
    expect(created.source).toBe("assistant");

    const again = await api("employee", "post", "/hr-requests", {
      subject: "Different words",
      description: "",
      category: "leave",
      sourceMessageId: abst.id,
    });
    expect(again.status).toBe(200);
    expect(createHrRequestResponseSchema.parse(again.body)).toMatchObject({
      existing: true,
      request: { id: created.id },
    });

    const detail = hrRequestDetailSchema.parse(
      (await api("employee", "get", `/hr-requests/${created.id}`)).body,
    );
    expect(detail.request.conversationId).toBe(abst.conversationId);
    // HR never gets the link into the employee's private chat.
    const hrView = hrRequestDetailSchema.parse(
      (await api("hr_manager", "get", `/hr-requests/${created.id}`)).body,
    );
    expect(hrView.request.conversationId).toBeNull();
  });

  it("refuses someone else's message or a normal answer as the source (404)", async () => {
    const colleagues = seedAbstention("employee2");
    const answered = seedAbstention("employee", "answered");
    for (const id of [colleagues.id, answered.id, randomUUID()]) {
      expectError(
        await api("employee", "post", "/hr-requests", {
          subject: "Leave",
          description: "",
          category: "leave",
          sourceMessageId: id,
        }),
        404,
        "RESOURCE_NOT_FOUND",
      );
    }
  });

  it("is rate limited per user", async () => {
    await build({ rateLimits: { requestCreatesPerUser: { limit: 2, windowMs: 60_000 } } });
    await raise();
    await raise();
    expectError(
      await api("employee", "post", "/hr-requests", { subject: "Third", description: "", category: "other" }),
      429,
      "RATE_LIMITED",
    );
  });
});

describe("who sees what", () => {
  it("employees and line managers see only their own; admins and HR managers see the company's", async () => {
    const mine = await raise("employee");
    await raise("employee2");
    await raise("line_manager");

    const list = async (who: string) =>
      listHrRequestsResponseSchema
        .parse((await api(who, "get", "/hr-requests")).body)
        .requests.map((r) => r.id);
    expect(await list("employee")).toEqual([mine.id]);
    expect(await list("line_manager")).toHaveLength(1);
    expect(await list("hr_manager")).toHaveLength(3);
    expect(await list("company_admin")).toHaveLength(3);
    expect(await list("bAdmin")).toHaveLength(0);

    expectError(await api("employee2", "get", `/hr-requests/${mine.id}`), 404, "RESOURCE_NOT_FOUND");
    expectError(await api("line_manager", "get", `/hr-requests/${mine.id}`), 404, "RESOURCE_NOT_FOUND");
    expectError(await api("bAdmin", "get", `/hr-requests/${mine.id}`), 404, "RESOURCE_NOT_FOUND");
    expectError(
      await api("employee2", "post", `/hr-requests/${mine.id}/comments`, { body: "hi" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await api("bAdmin", "patch", `/hr-requests/${mine.id}`, { status: "resolved" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
  });

  it("only HR can list assignees", async () => {
    expectError(await api("employee", "get", "/hr-requests/assignees"), 403, "FORBIDDEN");
    expectError(await api("line_manager", "get", "/hr-requests/assignees"), 403, "FORBIDDEN");
    const res = await api("hr_manager", "get", "/hr-requests/assignees");
    expect(res.status).toBe(200);
    expect(res.body.assignees.map((a: { userId: string }) => a.userId).sort()).toEqual(
      [users.company_admin!.id, users.hr_manager!.id].sort(),
    );
  });

  it("filters the HR queue", async () => {
    const leave = await raise("employee");
    const pay = await raise("employee2", { category: "pay_and_benefits" });
    await api("hr_manager", "patch", `/hr-requests/${pay.id}`, { assignedToUserId: users.hr_manager!.id });
    const ids = async (q: string) =>
      listHrRequestsResponseSchema
        .parse((await api("hr_manager", "get", `/hr-requests?${q}`)).body)
        .requests.map((r) => r.id);
    expect(await ids("category=leave")).toEqual([leave.id]);
    expect(await ids("assignee=unassigned")).toEqual([leave.id]);
    expect(await ids("assignee=me")).toEqual([pay.id]);
    expect(await ids("from=2026-12-14&to=2026-12-14")).toHaveLength(2);
    expect(await ids("from=2026-12-15")).toHaveLength(0);

    await api("hr_manager", "patch", `/hr-requests/${leave.id}`, { status: "closed" });
    expect(await ids("")).toEqual([pay.id]); // closed is hidden by default
    expect(await ids("status=closed")).toEqual([leave.id]);
    expectError(await api("hr_manager", "get", "/hr-requests?status=bogus"), 400, "VALIDATION_FAILED");
  });
});

describe("handling a request", () => {
  it("lets HR triage, assign, prioritise and resolve, recording first response and audit", async () => {
    const r = await raise();
    const triage = await api("hr_manager", "patch", `/hr-requests/${r.id}`, {
      status: "triaged",
      assignedToUserId: users.hr_manager!.id,
      priority: "high",
      dueAt: "2026-12-20T15:00:00+02:00",
    });
    expect(triage.status, JSON.stringify(triage.body)).toBe(200);
    expect(triage.body.request).toMatchObject({
      status: "triaged",
      priority: "high",
      assignee: { userId: users.hr_manager!.id, name: "Hlengiwe HR" },
      dueAt: "2026-12-20T13:00:00.000Z",
    });
    expect(world.request(r.id)!.firstResponseAt).not.toBeNull();

    const resolved = await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    expect(resolved.body.request.status).toBe("resolved");
    expect(resolved.body.request.resolvedAt).not.toBeNull();
    const audits = store.state.audit.filter((a) => a.action === "hr_request.updated");
    expect(audits.at(-1)!.metadataJson).toMatchObject({ fromStatus: "triaged", toStatus: "resolved" });
    // Audit rows never carry request text.
    expect(JSON.stringify(store.state.audit)).not.toContain("leave days");
  });

  it("refuses invalid moves and assignees", async () => {
    const r = await raise();
    expectError(
      await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "waiting_for_employee" }),
      409,
      "CONFLICT",
    );
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "triaged" });
    expectError(
      await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "open" }),
      409,
      "CONFLICT",
    );
    expectError(
      await api("hr_manager", "patch", `/hr-requests/${r.id}`, { assignedToUserId: users.employee2!.id }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await api("hr_manager", "patch", `/hr-requests/${r.id}`, { assignedToUserId: users.bAdmin!.id }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(await api("hr_manager", "patch", `/hr-requests/${r.id}`, {}), 400, "VALIDATION_FAILED");
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "closed" });
    expectError(
      await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "in_progress" }),
      409,
      "CONFLICT",
    );
    expectError(
      await api("hr_manager", "post", `/hr-requests/${r.id}/comments`, { body: "late" }),
      409,
      "CONFLICT",
    );
  });

  it("lets the requester only withdraw", async () => {
    const r = await raise();
    expectError(
      await api("employee", "patch", `/hr-requests/${r.id}`, { priority: "urgent" }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await api("employee", "patch", `/hr-requests/${r.id}`, { status: "resolved" }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await api("employee", "patch", `/hr-requests/${r.id}`, { status: "closed", priority: "low" }),
      403,
      "FORBIDDEN",
    );
    const withdrawn = await api("employee", "patch", `/hr-requests/${r.id}`, { status: "closed" });
    expect(withdrawn.body.request.status).toBe("closed");
    expectError(
      await api("employee", "post", `/hr-requests/${r.id}/comments`, { body: "Wait" }),
      409,
      "CONFLICT",
    );
  });

  it("moves the request back to HR when the employee replies, and reopens within 14 days only", async () => {
    const r = await raise();
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "triaged" });
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "waiting_for_employee" });
    const reply = await api("employee", "post", `/hr-requests/${r.id}/comments`, {
      body: "Here are the dates.",
    });
    expect(reply.status).toBe(201);
    expect(reply.body.request.status).toBe("in_progress");
    expect(reply.body.comment).toMatchObject({ fromHr: false, body: "Here are the dates." });

    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    const detail = hrRequestDetailSchema.parse((await api("employee", "get", `/hr-requests/${r.id}`)).body);
    expect(detail.can).toMatchObject({ comment: true, replyReopens: true, withdraw: false, manage: false });
    const reopened = await api("employee", "post", `/hr-requests/${r.id}/comments`, {
      body: "Still not right.",
    });
    expect(reopened.body.request.status).toBe("in_progress");

    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    world.backdateResolved(r.id, 15);
    expectError(
      await api("employee", "post", `/hr-requests/${r.id}/comments`, { body: "Again" }),
      409,
      "CONFLICT",
    );
  });

  it("shows HR replies as HR and sets the first response time", async () => {
    const r = await raise();
    clock = new Date(START.getTime() + 2 * 60 * 60 * 1000);
    const c = await api("hr_manager", "post", `/hr-requests/${r.id}/comments`, { body: "We're checking." });
    expect(c.body.comment).toMatchObject({ fromHr: true, author: { name: "Hlengiwe HR" } });
    expect(world.request(r.id)!.firstResponseAt?.toISOString()).toBe(clock.toISOString());
    expect(world.request(r.id)!.status).toBe("open"); // a reply alone doesn't change HR's status
    expectError(
      await api("hr_manager", "post", `/hr-requests/${r.id}/comments`, { body: "ID 8001015009087" }),
      400,
      "VALIDATION_FAILED",
    );
  });
});

describe("email notifications", () => {
  it("queues emails without any request text, to the right people", async () => {
    const r = await raise("employee");
    const created = notifyJobs();
    expect(created).toHaveLength(1);
    expect(created[0]!.payload).toMatchObject({
      template: "request_created",
      number: 1,
      category: "leave",
      audience: "hr",
    });
    expect((created[0]!.payload.recipients as string[]).sort()).toEqual(
      [users.company_admin!.id, users.hr_manager!.id].sort(),
    );

    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { assignedToUserId: users.company_admin!.id });
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "in_progress" });
    await api("hr_manager", "post", `/hr-requests/${r.id}/comments`, { body: "Looking into it" });
    await api("employee", "post", `/hr-requests/${r.id}/comments`, { body: "Thanks" });

    const byTemplate = (t: string) => notifyJobs().filter((j) => j.payload.template === t);
    expect(byTemplate("request_assigned")[0]!.payload.recipients).toEqual([users.company_admin!.id]);
    expect(byTemplate("request_status")[0]!.payload).toMatchObject({
      status: "in_progress",
      recipients: [users.employee!.id],
    });
    const comments = byTemplate("request_comment");
    expect(comments.map((j) => j.payload.audience)).toEqual(["requester", "hr"]);
    expect(comments[1]!.payload.recipients).toEqual([users.company_admin!.id]); // the assignee
    expect(JSON.stringify(notifyJobs())).not.toMatch(/Leave balance|leave days|Looking into|Thanks|@/);
  });

  it("queues nothing when the company turned emails off", async () => {
    store.state.companies.find((c) => c.id === coA)!.hrRequestEmails = false;
    const r = await raise();
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    expect(notifyJobs()).toHaveLength(0);
  });

  it("is switched by company admins only", async () => {
    expectError(await api("hr_manager", "patch", "/company", { hrRequestEmails: false }), 403, "FORBIDDEN");
    const res = await api("company_admin", "patch", "/company", { hrRequestEmails: false });
    expect(res.status).toBe(200);
    expect(res.body.hrRequestEmails).toBe(false);
  });
});

describe("worker: notify.email", () => {
  class FakeSender implements EmailSender {
    configured = true;
    sent: EmailMessage[] = [];
    failures: EmailError[] = [];
    async send(m: EmailMessage) {
      const f = this.failures.shift();
      if (f) throw f;
      this.sent.push(m);
    }
  }
  const worker = (sender?: EmailSender) =>
    createWorker({
      store: knowledge.workerStore(),
      storage: new FakeDocumentStorage(),
      embedder: new FakeEmbedder(),
      logger: createLogger("silent", "worker-test"),
      now: () => clock,
      workerId: "test-worker",
      ...(sender ? { email: { sender, appUrl: "https://app.example/" } } : {}),
      config: {
        pollIntervalMs: 1000,
        leaseSeconds: 300,
        ingestTimeoutMs: 30_000,
        limits: { maxBytes: 1, maxPages: 1, maxChunks: 1 },
      },
    });

  it("sends one plain email per active recipient, with a link and no request text", async () => {
    await raise();
    const sender = new FakeSender();
    expect(await worker(sender).tick()).toBe("sent");
    expect(sender.sent.map((m) => m.to).sort()).toEqual([
      "company_admin@alpha.example",
      "hr_manager@alpha.example",
    ]);
    const m = sender.sent[0]!;
    expect(m.subject).toBe("New HR request #1 (Leave)");
    expect(m.text).toContain("https://app.example/requests/");
    expect(m.text).not.toMatch(/balance|leave days|employee@/);
    expect(new Set(sender.sent.map((x) => x.idempotencyKey)).size).toBe(2);
    expect(notifyJobs()[0]!.status).toBe("succeeded");
  });

  it("skips (cancels) when email isn't configured, or nobody is still a member", async () => {
    await raise();
    expect(await worker().tick()).toBe("skipped");
    expect(notifyJobs()[0]).toMatchObject({ status: "cancelled", lastErrorCode: "email_not_configured" });

    knowledge.activeMembers.get(coA)!.clear();
    const r = await raise("employee2");
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    const sender = new FakeSender();
    while ((await worker(sender).tick()) !== null);
    expect(sender.sent).toHaveLength(0);
    expect(notifyJobs().every((j) => j.status === "cancelled")).toBe(true);
  });

  it("retries provider outages with backoff, then dead-letters; a rejected email fails at once", async () => {
    await raise();
    const sender = new FakeSender();
    sender.failures.push(new EmailError("unavailable", true, 503));
    const w = worker(sender);
    expect(await w.tick()).toBe("retry_scheduled");
    expect(await w.tick()).toBeNull(); // waiting for the backoff
    clock = new Date(clock.getTime() + 60_000);
    expect(await w.tick()).toBe("sent");

    const r = await raise("employee2");
    await api("hr_manager", "patch", `/hr-requests/${r.id}`, { status: "resolved" });
    sender.failures.push(new EmailError("rejected", false, 422));
    while ((await w.tick()) === "sent");
    expect(notifyJobs().some((j) => j.status === "failed" && j.lastErrorCode === "email_rejected")).toBe(
      true,
    );
  });
});

describe("M6 exit journey", () => {
  it("unsupported question → HR request → HR resolves → the employee sees it resolved", async () => {
    // 1. The assistant can't answer (no documents at all: no Claude call, abstention).
    const conv = await api("employee", "post", "/conversations", { question: "Can I buy extra leave days?" });
    const ask = await api("employee", "post", `/conversations/${conv.body.conversation.id}/messages`, {
      content: "Can I buy extra leave days?",
      clientMessageId: randomUUID(),
    });
    const answer = sendMessageResponseSchema.parse(ask.body).assistantMessage;
    expect(answer).toMatchObject({ outcome: "abstained", suggestHrContact: true });

    // 2. The employee raises a request from that answer.
    const created = await raise("employee", {
      subject: "Can I buy extra leave days?",
      description: "The assistant couldn't find this in our documents.",
      sourceMessageId: answer.id,
    });
    expect(created.source).toBe("assistant");

    // 3. HR sees it in the unassigned queue, takes it, replies and resolves it.
    const queue = listHrRequestsResponseSchema.parse(
      (await api("hr_manager", "get", "/hr-requests?assignee=unassigned")).body,
    );
    expect(queue.requests.map((r) => r.id)).toEqual([created.id]);
    await api("hr_manager", "patch", `/hr-requests/${created.id}`, {
      status: "in_progress",
      assignedToUserId: users.hr_manager!.id,
    });
    await api("hr_manager", "post", `/hr-requests/${created.id}/comments`, {
      body: "Yes, up to 5 days a year.",
    });
    expect(
      (await api("hr_manager", "patch", `/hr-requests/${created.id}`, { status: "resolved" })).status,
    ).toBe(200);

    // 4. The employee sees the outcome and HR's reply; emails were queued for each step.
    const detail = hrRequestDetailSchema.parse(
      (await api("employee", "get", `/hr-requests/${created.id}`)).body,
    );
    expect(detail.request.status).toBe("resolved");
    expect(detail.comments.map((c) => [c.fromHr, c.body])).toEqual([[true, "Yes, up to 5 days a year."]]);
    // No "assigned to you" email: the HR manager assigned the request to themselves.
    expect(notifyJobs().map((j) => j.payload.template)).toEqual([
      "request_created",
      "request_status",
      "request_comment",
      "request_status",
    ]);
    clock = new Date(clock.getTime() + 20 * DAY);
    expect(
      hrRequestDetailSchema.parse((await api("employee", "get", `/hr-requests/${created.id}`)).body).can
        .replyReopens,
    ).toBe(false);
  });
});
