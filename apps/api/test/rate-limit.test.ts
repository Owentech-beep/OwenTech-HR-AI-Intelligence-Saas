import { describe, expect, it } from "vitest";
import request from "supertest";
import { errorEnvelopeSchema } from "@owentech/shared";
import { WindowCounter } from "../src/middleware/rate-limit";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp } from "./support/harness";

/** Security review M4 / threat model T16. */

describe("WindowCounter", () => {
  it("allows `limit` hits per window, then blocks until the window resets", () => {
    let t = 0;
    const c = new WindowCounter({ limit: 2, windowMs: 1_000 }, () => t);
    expect(c.hit("k").allowed).toBe(true);
    expect(c.hit("k").allowed).toBe(true);
    const blocked = c.hit("k");
    expect(blocked).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(c.hit("other").allowed).toBe(true); // keys are independent
    t = 1_000;
    expect(c.hit("k").allowed).toBe(true);
  });

  it("keeps memory bounded when many keys are seen", () => {
    let t = 0;
    const c = new WindowCounter({ limit: 1, windowMs: 60_000 }, () => t, 100);
    for (let i = 0; i < 1_000; i++) c.hit(`k${i}`);
    expect(c.size).toBeLessThanOrEqual(100);
    t = 60_000; // all expired: swept on the next new key
    c.hit("fresh");
    expect(c.size).toBe(1);
  });
});

async function setup(opts: Parameters<typeof buildTestApp>[1]) {
  const store = new FakeDataStore();
  const harness = await buildTestApp(store, opts);
  const co = store.addCompany({ name: "Alpha Foods" });
  const admin = store.addUser("admin@alpha.example");
  store.addMembership(co.id, admin.id, "company_admin");
  const other = store.addCompany({ name: "Beta Logistics" });
  return { store, ...harness, co, other, admin, auth: `Bearer ${await harness.tokenFor(admin)}` };
}

function expectRateLimited(res: request.Response) {
  expect(res.status).toBe(429);
  expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  const body = errorEnvelopeSchema.parse(res.body);
  expect(body.error.code).toBe("RATE_LIMITED");
}

describe("rate limits on the API", () => {
  it("limits each signed-in user (429 + Retry-After + standard envelope)", async () => {
    const { app, auth } = await setup({ rateLimits: { user: { limit: 3, windowMs: 60_000 } } });
    for (let i = 0; i < 3; i++)
      expect((await request(app).get("/api/v1/me").set("Authorization", auth)).status).toBe(200);
    expectRateLimited(await request(app).get("/api/v1/me").set("Authorization", auth));
  });

  it("limits by IP before authentication, but never counts health checks", async () => {
    const { app } = await setup({ rateLimits: { ip: { limit: 2, windowMs: 60_000 } } });
    for (let i = 0; i < 5; i++) expect((await request(app).get("/api/v1/health/live")).status).toBe(200);
    expect((await request(app).get("/api/v1/me")).status).toBe(401);
    expect((await request(app).get("/api/v1/me")).status).toBe(401);
    expectRateLimited(await request(app).get("/api/v1/me"));
  });

  it("limits invitations per company", async () => {
    const { app, auth, mailer } = await setup({
      rateLimits: { invitationsPerCompany: { limit: 2, windowMs: 3_600_000 } },
    });
    const invite = (n: number) =>
      request(app)
        .post("/api/v1/company/invitations")
        .set("Authorization", auth)
        .send({ email: `person${n}@alpha.example`, role: "employee" });
    expect((await invite(1)).status).toBe(201);
    expect((await invite(2)).status).toBe(201);
    expectRateLimited(await invite(3));
    expect(mailer.sent).toHaveLength(2);
  });

  it("limits invitation look-ups and acceptance attempts per user (shared budget)", async () => {
    const { app, auth } = await setup({
      rateLimits: { invitationActionsPerUser: { limit: 3, windowMs: 600_000 } },
    });
    expect(
      (
        await request(app)
          .get("/api/v1/invitations/6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11")
          .set("Authorization", auth)
      ).status,
    ).toBe(404);
    const accept = () =>
      request(app)
        .post("/api/v1/invitations/accept")
        .set("Authorization", auth)
        .send({ invitationId: "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11" });
    expect((await accept()).status).toBe(404);
    expect((await accept()).status).toBe(404);
    expectRateLimited(await accept());
  });

  it("keeps rejecting tenant mismatches but stops auditing them after the cap", async () => {
    const { app, auth, store, other } = await setup({
      rateLimits: { mismatchAuditsPerUser: { limit: 2, windowMs: 600_000 } },
    });
    for (let i = 0; i < 4; i++) {
      const res = await request(app)
        .get("/api/v1/company")
        .set("Authorization", auth)
        .set("x-company-id", other.id);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("TENANT_MISMATCH");
    }
    expect(store.state.audit.filter((a) => a.action === "security.tenant_mismatch")).toHaveLength(2);
  });

  it("keeps refusing platform routes to non-admins but stops auditing them after the cap", async () => {
    const { app, auth, store } = await setup({
      rateLimits: { platformDeniedAuditsPerUser: { limit: 2, windowMs: 600_000 } },
    });
    for (let i = 0; i < 4; i++) {
      const res = await request(app).get("/api/v1/platform/companies").set("Authorization", auth);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
    expect(store.state.audit.filter((a) => a.action === "security.platform_access_denied")).toHaveLength(2);
  });
});
