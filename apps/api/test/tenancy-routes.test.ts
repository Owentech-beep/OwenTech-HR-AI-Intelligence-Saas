import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  companyResponseSchema,
  errorEnvelopeSchema,
  invitationSchema,
  meResponseSchema,
  membersResponseSchema,
  platformCompaniesResponseSchema,
  type CompanyRole,
} from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp, type FakeMailer } from "./support/harness";

type User = { id: string; email: string };

let store: FakeDataStore;
let app: Express;
let mailer: FakeMailer;
let tokenFor: (u: User) => Promise<string>;
let coA: ReturnType<FakeDataStore["addCompany"]>;
let coB: ReturnType<FakeDataStore["addCompany"]>;
const users: Record<string, User> = {};
const memberships: Record<string, string> = {};

const ROLES: CompanyRole[] = ["company_admin", "hr_manager", "line_manager", "employee"];

beforeEach(async () => {
  store = new FakeDataStore();
  ({ app, mailer, tokenFor } = await buildTestApp(store));
  coA = store.addCompany({ name: "Alpha Foods" });
  coB = store.addCompany({ name: "Beta Logistics" });
  for (const role of ROLES) {
    const u = store.addUser(`${role}@alpha.example`);
    users[role] = u;
    memberships[role] = store.addMembership(coA.id, u.id, role).id;
  }
  const bAdmin = store.addUser("admin@beta.example");
  users.bAdmin = bAdmin;
  memberships.bAdmin = store.addMembership(coB.id, bAdmin.id, "company_admin").id;
  users.nobody = store.addUser("nobody@example.com");
  const owner = store.addUser("owner@owentech.example");
  users.owner = owner;
  store.state.platformAdmins.push(owner.id);
});

async function as(who: string) {
  return `Bearer ${await tokenFor(users[who]!)}`;
}

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

describe("authentication", () => {
  it.each([
    ["get", "/api/v1/me"],
    ["get", "/api/v1/company"],
    ["get", "/api/v1/company/members"],
    ["post", "/api/v1/company/invitations"],
    ["post", "/api/v1/invitations/accept"],
    ["get", "/api/v1/platform/companies"],
    ["get", "/api/v1/does-not-exist"],
  ] as const)("%s %s without a token → 401", async (method, path) => {
    expectError(await request(app)[method](path), 401, "UNAUTHENTICATED");
  });

  it("rejects a malformed bearer token", async () => {
    const res = await request(app).get("/api/v1/me").set("Authorization", "Bearer abc");
    expectError(res, 401, "UNAUTHENTICATED");
  });

  it("health stays public", async () => {
    expect((await request(app).get("/api/v1/health/live")).status).toBe(200);
  });

  it("unknown routes are 404 once authenticated", async () => {
    const res = await request(app)
      .get("/api/v1/does-not-exist")
      .set("Authorization", await as("employee"));
    expectError(res, 404, "RESOURCE_NOT_FOUND");
  });
});

describe("GET /me", () => {
  it("returns active memberships and role", async () => {
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await as("hr_manager"));
    expect(res.status).toBe(200);
    const body = meResponseSchema.parse(res.body);
    expect(body.isPlatformAdmin).toBe(false);
    expect(body.memberships).toHaveLength(1);
    expect(body.memberships[0]).toMatchObject({ role: "hr_manager", company: { id: coA.id } });
  });

  it("user with no membership → 200 with memberships: [] (and tenant routes → NO_ACTIVE_MEMBERSHIP)", async () => {
    const auth = await as("nobody");
    const me = await request(app).get("/api/v1/me").set("Authorization", auth);
    expect(me.status).toBe(200);
    expect(meResponseSchema.parse(me.body).memberships).toEqual([]);
    expectError(
      await request(app).get("/api/v1/company").set("Authorization", auth),
      403,
      "NO_ACTIVE_MEMBERSHIP",
    );
  });

  it("ignores x-company-id (identity level) and omits deactivated memberships", async () => {
    store.addMembership(coB.id, users.employee!.id, "employee", "deactivated");
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await as("employee"))
      .set("x-company-id", coB.id);
    expect(res.status).toBe(200);
    expect(meResponseSchema.parse(res.body).memberships.map((m) => m.company.id)).toEqual([coA.id]);
  });

  it("flags platform admins", async () => {
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await as("owner"));
    expect(meResponseSchema.parse(res.body).isPlatformAdmin).toBe(true);
  });

  it("still works for a suspended company and shows the status", async () => {
    store.setCompanyStatus(coA.id, "suspended");
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await as("company_admin"));
    expect(res.status).toBe(200);
    expect(meResponseSchema.parse(res.body).memberships[0]!.company.status).toBe("suspended");
  });
});

describe("tenant context", () => {
  it("multi-company user without a selection → 409 COMPANY_SELECTION_REQUIRED", async () => {
    store.addMembership(coB.id, users.employee!.id, "employee");
    const res = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await as("employee"));
    expectError(res, 409, "COMPANY_SELECTION_REQUIRED");
  });

  it("multi-company user selecting one of their companies → that company", async () => {
    store.addMembership(coB.id, users.employee!.id, "employee");
    const res = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await as("employee"))
      .set("x-company-id", coB.id);
    expect(res.status).toBe(200);
    expect(companyResponseSchema.parse(res.body).id).toBe(coB.id);
  });

  it("header naming another company → 403 TENANT_MISMATCH and an audit event", async () => {
    const res = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await as("company_admin"))
      .set("x-company-id", coB.id);
    expectError(res, 403, "TENANT_MISMATCH");
    expect(JSON.stringify(res.body)).not.toContain("Beta");
    const ev = store.state.audit.find((a) => a.action === "security.tenant_mismatch");
    expect(ev).toMatchObject({ companyId: coA.id, actorUserId: users.company_admin!.id });
    expect(ev!.metadataJson).toEqual({ source: "header", attemptedCompanyId: coB.id });
  });

  it("role changes take effect on the next request", async () => {
    const auth = await as("employee");
    expectError(
      await request(app).get("/api/v1/company/members").set("Authorization", auth),
      403,
      "FORBIDDEN",
    );
    store.state.memberships.find((m) => m.id === memberships.employee)!.role = "hr_manager";
    expect((await request(app).get("/api/v1/company/members").set("Authorization", auth)).status).toBe(200);
  });
});

describe("suspension", () => {
  it.each(["suspended", "cancelled"] as const)(
    "%s company → 403 COMPANY_SUSPENDED on tenant routes",
    async (status) => {
      store.setCompanyStatus(coA.id, status);
      const auth = await as("company_admin");
      expectError(
        await request(app).get("/api/v1/company").set("Authorization", auth),
        403,
        "COMPANY_SUSPENDED",
      );
      expectError(
        await request(app).get("/api/v1/company/members").set("Authorization", auth),
        403,
        "COMPANY_SUSPENDED",
      );
      expectError(
        await request(app)
          .post("/api/v1/company/invitations")
          .set("Authorization", auth)
          .send({ email: "x@alpha.example", role: "employee" }),
        403,
        "COMPANY_SUSPENDED",
      );
    },
  );

  it("trial companies are allowed", async () => {
    store.setCompanyStatus(coA.id, "trial");
    expect(
      (
        await request(app)
          .get("/api/v1/company")
          .set("Authorization", await as("employee"))
      ).status,
    ).toBe(200);
  });
});

describe("RBAC matrix", () => {
  const matrix: Record<CompanyRole, { readMembers: number; patchCompany: number; patchMember: number }> = {
    company_admin: { readMembers: 200, patchCompany: 200, patchMember: 200 },
    hr_manager: { readMembers: 200, patchCompany: 403, patchMember: 403 },
    line_manager: { readMembers: 403, patchCompany: 403, patchMember: 403 },
    employee: { readMembers: 403, patchCompany: 403, patchMember: 403 },
  };

  it.each(ROLES)("%s", async (role) => {
    const auth = await as(role);
    const expected = matrix[role];

    const company = await request(app).get("/api/v1/company").set("Authorization", auth);
    expect(company.status).toBe(200);
    expect(companyResponseSchema.parse(company.body)).toMatchObject({
      id: coA.id,
      hrManagersCanInvite: true,
    });

    const members = await request(app).get("/api/v1/company/members").set("Authorization", auth);
    expect(members.status).toBe(expected.readMembers);
    if (members.status === 200) {
      const list = membersResponseSchema.parse(members.body).members;
      expect(list.map((m) => m.email)).not.toContain("admin@beta.example");
      expect(list).toHaveLength(4);
    }

    const patch = await request(app)
      .patch("/api/v1/company")
      .set("Authorization", auth)
      .send({ name: "Alpha Foods SA" });
    expect(patch.status).toBe(expected.patchCompany);

    const member = await request(app)
      .patch(`/api/v1/company/members/${memberships.employee}`)
      .set("Authorization", auth)
      .send({ role: "line_manager" });
    expect(member.status).toBe(expected.patchMember);
  });

  it.each([
    ["company_admin", "company_admin", 201],
    ["company_admin", "hr_manager", 201],
    ["hr_manager", "employee", 201],
    ["hr_manager", "line_manager", 201],
    ["hr_manager", "hr_manager", 403],
    ["hr_manager", "company_admin", 403],
    ["line_manager", "employee", 403],
    ["employee", "employee", 403],
  ] as const)("%s inviting %s → %i", async (inviter, role, status) => {
    const res = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await as(inviter))
      .send({ email: `new-${role}@alpha.example`, role });
    expect(res.status).toBe(status);
  });

  it("HR managers cannot invite when the company setting is off", async () => {
    store.state.companies.find((c) => c.id === coA.id)!.hrManagersCanInvite = false;
    const res = await request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await as("hr_manager"))
      .send({ email: "new@alpha.example", role: "employee" });
    expectError(res, 403, "FORBIDDEN");
  });

  it("company admins cannot call platform routes (403, audited)", async () => {
    const auth = await as("company_admin");
    expectError(
      await request(app).get("/api/v1/platform/companies").set("Authorization", auth),
      403,
      "FORBIDDEN",
    );
    expectError(
      await request(app)
        .post("/api/v1/platform/companies")
        .set("Authorization", auth)
        .send({ name: "Gamma", slug: "gamma", firstAdminEmail: "g@gamma.example" }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await request(app)
        .post(`/api/v1/platform/companies/${coB.id}/suspend`)
        .set("Authorization", auth)
        .send({ reason: "unpaid" }),
      403,
      "FORBIDDEN",
    );
    expect(store.state.audit.filter((a) => a.action === "security.platform_access_denied")).toHaveLength(3);
    expect(store.state.companies.find((c) => c.id === coB.id)!.status).toBe("active");
  });
});

describe("PATCH /company", () => {
  it("updates name/timezone/setting and audits the field names only", async () => {
    const res = await request(app)
      .patch("/api/v1/company")
      .set("Authorization", await as("company_admin"))
      .send({ name: "Alpha Foods SA", timezone: "Africa/Johannesburg", hrManagersCanInvite: false });
    expect(res.status).toBe(200);
    expect(companyResponseSchema.parse(res.body)).toMatchObject({
      name: "Alpha Foods SA",
      hrManagersCanInvite: false,
    });
    expect(store.state.audit.at(-1)).toMatchObject({
      action: "company.updated",
      metadataJson: { fields: ["name", "timezone", "hrManagersCanInvite"] },
    });
  });

  it("rejects unknown fields (e.g. status) and bad timezones", async () => {
    const auth = await as("company_admin");
    expectError(
      await request(app).patch("/api/v1/company").set("Authorization", auth).send({ status: "active" }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await request(app).patch("/api/v1/company").set("Authorization", auth).send({ timezone: "Mars/Base" }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await request(app).patch("/api/v1/company").set("Authorization", auth).send({}),
      400,
      "VALIDATION_FAILED",
    );
  });
});

describe("PATCH /company/members/:id", () => {
  it("changes role and audits from/to", async () => {
    const res = await request(app)
      .patch(`/api/v1/company/members/${memberships.employee}`)
      .set("Authorization", await as("company_admin"))
      .send({ role: "line_manager" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: "line_manager", status: "active" });
    expect(store.state.audit.at(-1)).toMatchObject({
      action: "membership.role_changed",
      metadataJson: { fromRole: "employee", toRole: "line_manager" },
    });
  });

  it("deactivates a member (they lose access on the next request)", async () => {
    const res = await request(app)
      .patch(`/api/v1/company/members/${memberships.employee}`)
      .set("Authorization", await as("company_admin"))
      .send({ status: "deactivated" });
    expect(res.status).toBe(200);
    expectError(
      await request(app)
        .get("/api/v1/company")
        .set("Authorization", await as("employee")),
      403,
      "NO_ACTIVE_MEMBERSHIP",
    );
  });

  it("cannot demote or deactivate the last active admin → 409 LAST_ADMIN (no change, no audit)", async () => {
    const auth = await as("company_admin");
    const before = store.state.audit.length;
    for (const body of [{ role: "hr_manager" }, { status: "deactivated" }]) {
      expectError(
        await request(app)
          .patch(`/api/v1/company/members/${memberships.company_admin}`)
          .set("Authorization", auth)
          .send(body),
        409,
        "LAST_ADMIN",
      );
    }
    expect(store.state.memberships.find((m) => m.id === memberships.company_admin)).toMatchObject({
      role: "company_admin",
      status: "active",
    });
    expect(store.state.audit.length).toBe(before);
  });

  it("allows demoting an admin when another admin remains", async () => {
    const auth = await as("company_admin");
    await request(app)
      .patch(`/api/v1/company/members/${memberships.hr_manager}`)
      .set("Authorization", auth)
      .send({ role: "company_admin" })
      .expect(200);
    await request(app)
      .patch(`/api/v1/company/members/${memberships.company_admin}`)
      .set("Authorization", auth)
      .send({ role: "employee" })
      .expect(200);
  });

  it("another company's membership id → 404 (no existence leak)", async () => {
    const res = await request(app)
      .patch(`/api/v1/company/members/${memberships.bAdmin}`)
      .set("Authorization", await as("company_admin"))
      .send({ role: "employee" });
    expectError(res, 404, "RESOURCE_NOT_FOUND");
    expect(store.state.memberships.find((m) => m.id === memberships.bAdmin)!.role).toBe("company_admin");
  });

  it("non-UUID id → 404; invalid role → 400", async () => {
    const auth = await as("company_admin");
    expectError(
      await request(app)
        .patch("/api/v1/company/members/abc")
        .set("Authorization", auth)
        .send({ role: "employee" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app)
        .patch(`/api/v1/company/members/${memberships.employee}`)
        .set("Authorization", auth)
        .send({ role: "platform_owner" }),
      400,
      "VALIDATION_FAILED",
    );
  });
});

describe("invitations", () => {
  const invite = async (who: string, body: object) =>
    request(app)
      .post("/api/v1/company/invitations")
      .set("Authorization", await as(who))
      .send(body);

  it("creates an invitation, sends one email and audits without the email address", async () => {
    const res = await invite("company_admin", { email: "New.Person@Alpha.example", role: "employee" });
    expect(res.status).toBe(201);
    const inv = invitationSchema.parse(res.body);
    expect(inv).toMatchObject({ email: "new.person@alpha.example", role: "employee", status: "pending" });
    expect(mailer.sent).toEqual([{ email: "new.person@alpha.example", invitationId: inv.id }]);
    const ev = store.state.audit.find((a) => a.action === "invitation.created")!;
    expect(JSON.stringify(ev)).not.toContain("new.person");
  });

  it("platform_owner is never invitable", async () => {
    expectError(
      await invite("company_admin", { email: "x@alpha.example", role: "platform_owner" }),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("re-inviting a pending invitation is idempotent (same row, no second email within cooldown)", async () => {
    const first = await invite("company_admin", { email: "dup@alpha.example", role: "employee" });
    const second = await invite("company_admin", { email: "dup@alpha.example", role: "employee" });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(store.state.invitations.filter((i) => i.email === "dup@alpha.example")).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);
  });

  it("inviting an active member → 409 ALREADY_MEMBER", async () => {
    expectError(
      await invite("company_admin", { email: "employee@alpha.example", role: "employee" }),
      409,
      "ALREADY_MEMBER",
    );
  });

  it("an email that is a member of ANOTHER company can be invited (no cross-company leak)", async () => {
    expect((await invite("company_admin", { email: "admin@beta.example", role: "employee" })).status).toBe(
      201,
    );
  });

  it("email failure → 503, and a retry sends it", async () => {
    mailer.fail = true;
    expectError(
      await invite("company_admin", { email: "retry@alpha.example", role: "employee" }),
      503,
      "SERVICE_UNAVAILABLE",
    );
    mailer.fail = false;
    const retry = await invite("company_admin", { email: "retry@alpha.example", role: "employee" });
    expect(retry.status).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    expect(store.state.invitations.filter((i) => i.email === "retry@alpha.example")).toHaveLength(1);
  });

  it("revokes a pending invitation (204) and audits it", async () => {
    const inv = store.addInvitation(coA.id, "gone@alpha.example", "employee");
    const res = await request(app)
      .delete(`/api/v1/company/invitations/${inv.id}`)
      .set("Authorization", await as("hr_manager"));
    expect(res.status).toBe(204);
    expect(store.state.invitations.find((i) => i.id === inv.id)!.status).toBe("revoked");
    expect(store.state.audit.at(-1)).toMatchObject({ action: "invitation.revoked", targetId: inv.id });
  });

  it("HR manager cannot revoke an admin invitation; employees cannot revoke at all", async () => {
    const inv = store.addInvitation(coA.id, "boss@alpha.example", "company_admin");
    expectError(
      await request(app)
        .delete(`/api/v1/company/invitations/${inv.id}`)
        .set("Authorization", await as("hr_manager")),
      403,
      "FORBIDDEN",
    );
    expectError(
      await request(app)
        .delete(`/api/v1/company/invitations/${inv.id}`)
        .set("Authorization", await as("employee")),
      403,
      "FORBIDDEN",
    );
  });

  it("revoking another company's invitation → 404", async () => {
    const inv = store.addInvitation(coB.id, "b@beta.example", "employee");
    expectError(
      await request(app)
        .delete(`/api/v1/company/invitations/${inv.id}`)
        .set("Authorization", await as("company_admin")),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expect(store.state.invitations.find((i) => i.id === inv.id)!.status).toBe("pending");
  });
});

describe("POST /invitations/accept", () => {
  it("binds the membership to the signed-in user whose email matches", async () => {
    const inv = store.addInvitation(coB.id, "employee@alpha.example", "line_manager");
    const res = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await as("employee"))
      .send({ invitationId: inv.id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ companyId: coB.id, outcome: "created" });
    const me = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await as("employee"));
    expect(meResponseSchema.parse(me.body).memberships).toHaveLength(2);
  });

  it("a different signed-in email → 403 and no membership", async () => {
    const inv = store.addInvitation(coB.id, "someone@beta.example", "employee");
    const res = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await as("employee"))
      .send({ invitationId: inv.id });
    expectError(res, 403, "FORBIDDEN");
    expect(store.state.memberships.filter((m) => m.companyId === coB.id)).toHaveLength(1);
  });

  it("unknown, expired or revoked invitations → 404", async () => {
    const auth = await as("employee");
    const expired = store.addInvitation(coB.id, "employee@alpha.example", "employee", {
      expiresAt: new Date(Date.now() - 1000),
    });
    const revoked = store.addInvitation(coA.id, "employee@alpha.example", "employee", { status: "revoked" });
    for (const id of [crypto.randomUUID(), expired.id, revoked.id]) {
      expectError(
        await request(app)
          .post("/api/v1/invitations/accept")
          .set("Authorization", auth)
          .send({ invitationId: id }),
        404,
        "RESOURCE_NOT_FOUND",
      );
    }
  });

  it("rejects extra fields such as companyId", async () => {
    const res = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", await as("employee"))
      .send({ invitationId: crypto.randomUUID(), companyId: coB.id });
    expectError(res, 400, "VALIDATION_FAILED");
  });
});

describe("platform owner", () => {
  it("creates a company and invites its first admin", async () => {
    const res = await request(app)
      .post("/api/v1/platform/companies")
      .set("Authorization", await as("owner"))
      .send({ name: "Gamma Retail", slug: "gamma-retail", firstAdminEmail: "Boss@Gamma.example" });
    expect(res.status).toBe(201);
    expect(res.body.company).toMatchObject({ name: "Gamma Retail", status: "trial", memberCount: 0 });
    expect(res.body.emailSent).toBe(true);
    expect(mailer.sent[0]).toMatchObject({
      email: "boss@gamma.example",
      invitationId: res.body.invitationId,
    });
    expect(store.state.audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["company.created", "invitation.created"]),
    );
  });

  it("duplicate slug → 409", async () => {
    const res = await request(app)
      .post("/api/v1/platform/companies")
      .set("Authorization", await as("owner"))
      .send({ name: "Alpha Again", slug: coA.slug, firstAdminEmail: "x@alpha.example" });
    expectError(res, 409, "CONFLICT");
  });

  it("lists companies with aggregate member counts only", async () => {
    const res = await request(app)
      .get("/api/v1/platform/companies")
      .set("Authorization", await as("owner"));
    expect(res.status).toBe(200);
    const body = platformCompaniesResponseSchema.parse(res.body);
    expect(body.companies.find((c) => c.id === coA.id)!.memberCount).toBe(4);
    expect(JSON.stringify(res.body)).not.toContain("@");
  });

  it("suspends and reactivates; suspended members are blocked immediately", async () => {
    const auth = await as("owner");
    const s = await request(app)
      .post(`/api/v1/platform/companies/${coA.id}/suspend`)
      .set("Authorization", auth)
      .send({ reason: "unpaid invoice" });
    expect(s.status).toBe(200);
    expect(s.body.status).toBe("suspended");
    expectError(
      await request(app)
        .get("/api/v1/company")
        .set("Authorization", await as("employee")),
      403,
      "COMPANY_SUSPENDED",
    );

    expectError(
      await request(app)
        .post(`/api/v1/platform/companies/${coA.id}/suspend`)
        .set("Authorization", auth)
        .send({ reason: "again" }),
      409,
      "CONFLICT",
    );

    const r = await request(app)
      .post(`/api/v1/platform/companies/${coA.id}/reactivate`)
      .set("Authorization", auth)
      .send({});
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("active");
    expect(
      (
        await request(app)
          .get("/api/v1/company")
          .set("Authorization", await as("employee"))
      ).status,
    ).toBe(200);
    expect(store.state.audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["company.suspended", "company.reactivated"]),
    );
  });

  it("unknown or non-UUID company id → 404; missing reason → 400", async () => {
    const auth = await as("owner");
    expectError(
      await request(app)
        .post(`/api/v1/platform/companies/${crypto.randomUUID()}/suspend`)
        .set("Authorization", auth)
        .send({ reason: "unpaid" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app)
        .post("/api/v1/platform/companies/nope/suspend")
        .set("Authorization", auth)
        .send({ reason: "unpaid" }),
      404,
      "RESOURCE_NOT_FOUND",
    );
    expectError(
      await request(app)
        .post(`/api/v1/platform/companies/${coA.id}/suspend`)
        .set("Authorization", auth)
        .send({}),
      400,
      "VALIDATION_FAILED",
    );
  });
});
