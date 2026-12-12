import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { PgDataStore } from "../../src/tenancy/pg-store";
import { buildTestApp, type FakeMailer } from "../support/harness";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";

/** M2 flows end-to-end through the API against the dev database (rolled back). */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M2 flows on Postgres (dev, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let app: Express;
  let mailer: FakeMailer;
  let tokenFor: (u: { id: string; email: string }) => Promise<string>;
  const auth = async (u: { id: string; email: string }) => `Bearer ${await tokenFor(u)}`;

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    ({ app, mailer, tokenFor } = await buildTestApp(new PgDataStore(db.database)));
  }, 60_000);

  afterAll(async () => {
    await db?.rollback();
  });

  it("GET /me upserts the profile and lists only active memberships", async () => {
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await auth(s.users.aAdmin));
    expect(res.status).toBe(200);
    expect(res.body.memberships.map((m: { company: { id: string } }) => m.company.id)).toEqual([s.coA.id]);
    expect(res.body.isPlatformAdmin).toBe(false);
  });

  it("GET /company/members returns Company A only", async () => {
    const res = await request(app)
      .get("/api/v1/company/members")
      .set("Authorization", await auth(s.users.aAdmin));
    expect(res.status).toBe(200);
    expect(res.body.members.map((m: { userId: string }) => m.userId).sort()).toEqual(
      [s.users.aAdmin.id, s.users.aEmployee.id].sort(),
    );
  });

  it("invite → idempotent re-invite → accept by the matching user", async () => {
    const adminAuth = await auth(s.users.aAdmin);
    const first = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", adminAuth)
      .send({ email: s.users.loner.email, role: "line_manager" });
    expect(first.status).toBe(201);
    const again = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", adminAuth)
      .send({ email: s.users.loner.email, role: "line_manager" });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(mailer.sent.filter((m) => m.invitationId === first.body.id)).toHaveLength(1);

    const wrong = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(s.users.bAdmin))
      .send({ invitationId: first.body.id });
    expect(wrong.status).toBe(403);

    const ok = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(s.users.loner))
      .send({ invitationId: first.body.id });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ companyId: s.coA.id, outcome: "created" });

    const company = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(s.users.loner));
    expect(company.status).toBe(200);
    expect(company.body.id).toBe(s.coA.id);
  });

  it("full invitation lifecycle on Postgres: invite → preview → accept → access, no reuse, no role choice", async () => {
    const invitee = s.users.invitee;
    const inv = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await auth(s.users.aAdmin))
      .send({ email: invitee.email, role: "hr_manager" });
    expect(inv.status).toBe(201);
    const id = inv.body.id as string;

    const pre = await request(app)
      .get(`/api/v1/invitations/${id}`)
      .set("Authorization", await auth(invitee));
    expect(pre.status).toBe(200);
    expect(pre.body).toMatchObject({
      invitationId: id,
      companyName: s.coA.name,
      role: "hr_manager",
      status: "pending",
      acceptedByMe: false,
      alreadyMember: false,
    });

    const sneaky = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(invitee))
      .send({ invitationId: id, role: "company_admin" });
    expect(sneaky.status).toBe(400);

    const ok = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(invitee))
      .send({ invitationId: id });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ companyId: s.coA.id, outcome: "created" });

    const again = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(invitee))
      .send({ invitationId: id });
    expect(again.body.outcome).toBe("already_accepted");

    const post = await request(app)
      .get(`/api/v1/invitations/${id}`)
      .set("Authorization", await auth(invitee));
    expect(post.body).toMatchObject({ status: "accepted", acceptedByMe: true, alreadyMember: true });

    const rows = await db.conn<{ role: string; status: string }[]>`
      select role, status from public.company_memberships where user_id = ${invitee.id}`;
    expect(rows).toEqual([{ role: "hr_manager", status: "active" }]);

    const company = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(invitee));
    expect(company.body.id).toBe(s.coA.id);
    const other = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(invitee))
      .set("x-company-id", s.coB.id);
    expect(other.status).toBe(403);
  });

  it("accept checks the CONFIRMED email in Supabase Auth, not the token's email claim", async () => {
    const adminAuth = await auth(s.users.aAdmin);
    const inv = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", adminAuth)
      .send({ email: s.users.unconfirmed.email, role: "employee" });
    expect(inv.status).toBe(201);

    // A token that CLAIMS the invited email, but belongs to a different account (bAdmin).
    const forged = await request(app)
      .post("/api/v1/invitations/accept")
      .set(
        "Authorization",
        `Bearer ${await tokenFor({ id: s.users.bAdmin.id, email: s.users.unconfirmed.email })}`,
      )
      .send({ invitationId: inv.body.id });
    expect(forged.status).toBe(403);

    // The real owner of the address, who has not confirmed it yet.
    const unconfirmed = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await auth(s.users.unconfirmed))
      .send({ invitationId: inv.body.id });
    expect(unconfirmed.status).toBe(403);

    const [n] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.company_memberships
      where company_id = ${s.coA.id} and user_id in (${s.users.bAdmin.id}, ${s.users.unconfirmed.id})`;
    expect(n!.n).toBe(0);
  });

  it("an invitation into a suspended company cannot be accepted (404)", async () => {
    const inv = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await auth(s.users.aAdmin))
      .send({ email: s.users.platformOwner.email, role: "employee" });
    expect(inv.status).toBe(201);

    await db.conn`update public.companies set status = 'suspended' where id = ${s.coA.id}`;
    try {
      const res = await request(app)
        .post("/api/v1/invitations/accept")
        .set("Authorization", await auth(s.users.platformOwner))
        .send({ invitationId: inv.body.id });
      expect(res.status).toBe(404);
    } finally {
      await db.conn`update public.companies set status = 'active' where id = ${s.coA.id}`;
    }
    const [n] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.company_memberships
      where company_id = ${s.coA.id} and user_id = ${s.users.platformOwner.id}`;
    expect(n!.n).toBe(0);
  });

  it("inviting an active member → 409 ALREADY_MEMBER", async () => {
    const res = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await auth(s.users.aAdmin))
      .send({ email: s.users.aEmployee.email, role: "employee" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ALREADY_MEMBER");
  });

  it("last active admin cannot be demoted (409), and nothing is written", async () => {
    const res = await request(app)
      .patch(`/api/v1/company/members/${s.memberships.aAdmin}`)
      .set("Authorization", await auth(s.users.aAdmin))
      .send({ role: "employee" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("LAST_ADMIN");
    const [m] = await db.conn<
      { role: string }[]
    >`select role from public.company_memberships where id = ${s.memberships.aAdmin}`;
    expect(m!.role).toBe("company_admin");
  });

  it("tenant mismatch writes an audit event for the caller's own company", async () => {
    const res = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(s.users.aAdmin))
      .set("x-company-id", s.coB.id);
    expect(res.status).toBe(403);
    const rows = await db.conn<{ company_id: string; metadata_json: Record<string, unknown> }[]>`
      select company_id, metadata_json from public.audit_events
      where action = 'security.tenant_mismatch' and actor_user_id = ${s.users.aAdmin.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      company_id: s.coA.id,
      metadata_json: { source: "header", attemptedCompanyId: s.coB.id },
    });
  });

  it("platform owner: create, list, suspend (members blocked), reactivate", async () => {
    const owner = await auth(s.users.platformOwner);
    const slug = `it-gamma-${Date.now()}`;
    const created = await request(app)
      .post("/api/v1/platform/companies")
      .set("Authorization", owner)
      .send({ name: "IT Gamma", slug, firstAdminEmail: `gamma-${Date.now()}@it.owentech.invalid` });
    expect(created.status).toBe(201);
    expect(created.body.company).toMatchObject({ slug, status: "trial", memberCount: 0 });

    const list = await request(app).get("/api/v1/platform/companies").set("Authorization", owner);
    expect(list.status).toBe(200);
    expect(list.body.companies.some((c: { slug: string }) => c.slug === slug)).toBe(true);

    const dup = await request(app)
      .post("/api/v1/platform/companies")
      .set("Authorization", owner)
      .send({ name: "IT Gamma 2", slug, firstAdminEmail: "x@it.owentech.invalid" });
    expect(dup.status).toBe(409);

    const sus = await request(app)
      .post(`/api/v1/platform/companies/${s.coB.id}/suspend`)
      .set("Authorization", owner)
      .send({ reason: "integration test" });
    expect(sus.status).toBe(200);
    const blocked = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(s.users.bAdmin));
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("COMPANY_SUSPENDED");
    const me = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await auth(s.users.bAdmin));
    expect(me.body.memberships[0].company.status).toBe("suspended");

    const re = await request(app)
      .post(`/api/v1/platform/companies/${s.coB.id}/reactivate`)
      .set("Authorization", owner)
      .send({});
    expect(re.status).toBe(200);
    expect(re.body.status).toBe("active");

    const companyAdmin = await request(app)
      .get("/api/v1/platform/companies")
      .set("Authorization", await auth(s.users.aAdmin));
    expect(companyAdmin.status).toBe(403);
  });
});
