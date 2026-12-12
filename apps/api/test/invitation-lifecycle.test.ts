import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  acceptInvitationResponseSchema,
  errorEnvelopeSchema,
  invitationPreviewSchema,
  type CompanyRole,
} from "@owentech/shared";
import { FakeDataStore } from "./support/fake-store";
import { buildTestApp, type FakeMailer } from "./support/harness";

/**
 * The invitation lifecycle end to end through the API (docs/api.md "Invitations"):
 * invite → preview → accept → company access, plus every way it must fail.
 */

type User = { id: string; email: string };

let store: FakeDataStore;
let app: Express;
let mailer: FakeMailer;
let tokenFor: (u: User) => Promise<string>;
let coA: ReturnType<FakeDataStore["addCompany"]>;
let coB: ReturnType<FakeDataStore["addCompany"]>;
let admin: User;
let invitee: User;

const auth = async (u: User) => `Bearer ${await tokenFor(u)}`;

beforeEach(async () => {
  store = new FakeDataStore();
  ({ app, mailer, tokenFor } = await buildTestApp(store));
  coA = store.addCompany({ name: "Acacia Logistics" });
  coB = store.addCompany({ name: "Baobab Retail" });
  admin = store.addUser("admin@acacia.example");
  store.addMembership(coA.id, admin.id, "company_admin");
  const bAdmin = store.addUser("admin@baobab.example");
  store.addMembership(coB.id, bAdmin.id, "company_admin");
  // Signed in through the invite email (confirmed in Supabase Auth) but has never called /me.
  invitee = store.addAuthUser("lerato@acacia.example");
});

async function invite(email: string, role: CompanyRole = "hr_manager") {
  const res = await request(app)
    .post("/api/v1/company/invitations")
    .set("Authorization", await auth(admin))
    .send({ email, role });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

const preview = async (u: User, id: string) =>
  request(app)
    .get(`/api/v1/invitations/${id}`)
    .set("Authorization", await auth(u));
const accept = async (u: User, body: Record<string, unknown>) =>
  request(app)
    .post("/api/v1/invitations/accept")
    .set("Authorization", await auth(u))
    .send(body);

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe(code);
}

describe("invitation lifecycle", () => {
  it("invite → preview → accept → member of the right company with the invited role", async () => {
    const id = await invite(invitee.email, "hr_manager");
    expect(mailer.sent).toEqual([expect.objectContaining({ email: invitee.email, invitationId: id })]);

    const before = await preview(invitee, id);
    expect(before.status).toBe(200);
    expect(invitationPreviewSchema.parse(before.body)).toMatchObject({
      invitationId: id,
      companyName: "Acacia Logistics",
      role: "hr_manager",
      status: "pending",
      acceptedByMe: false,
      alreadyMember: false,
    });

    const res = await accept(invitee, { invitationId: id });
    expect(res.status).toBe(200);
    const body = acceptInvitationResponseSchema.parse(res.body);
    expect(body).toMatchObject({ companyId: coA.id, outcome: "created" });

    const membership = store.state.memberships.find((m) => m.id === body.membershipId)!;
    expect(membership).toMatchObject({
      companyId: coA.id,
      userId: invitee.id,
      role: "hr_manager",
      status: "active",
    });
    expect(store.state.audit.at(-1)).toMatchObject({
      action: "invitation.accepted",
      companyId: coA.id,
      actorUserId: invitee.id,
      metadataJson: { invitationId: id, role: "hr_manager", outcome: "created" },
    });

    const me = await request(app)
      .get("/api/v1/me")
      .set("Authorization", await auth(invitee));
    expect(me.body.memberships).toEqual([
      expect.objectContaining({ role: "hr_manager", company: expect.objectContaining({ id: coA.id }) }),
    ]);
    const company = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(invitee));
    expect(company.status).toBe(200);
    expect(company.body.id).toBe(coA.id);
  });

  it("an invitation cannot be reused: same person gets an idempotent answer, nobody gets a second membership", async () => {
    const id = await invite(invitee.email);
    expect((await accept(invitee, { invitationId: id })).body.outcome).toBe("created");

    const again = await accept(invitee, { invitationId: id });
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe("already_accepted");
    expect(store.state.memberships.filter((m) => m.userId === invitee.id)).toHaveLength(1);

    const after = await preview(invitee, id);
    expect(after.body).toMatchObject({ status: "accepted", acceptedByMe: true, alreadyMember: true });

    // Someone else holding the same link (and somehow the same confirmed address) cannot use it again.
    const other = store.addAuthUser("someone-else@acacia.example");
    store.state.authUsers.find((u) => u.id === other.id)!.email = invitee.email;
    expectError(await accept(other, { invitationId: id }), 404, "RESOURCE_NOT_FOUND");
    expect((await preview(other, id)).body).toMatchObject({ status: "accepted", acceptedByMe: false });
    expect(store.state.memberships.filter((m) => m.userId === other.id)).toHaveLength(0);
  });

  it("the role and company cannot be chosen by the invitee", async () => {
    const id = await invite(invitee.email, "employee");
    for (const extra of [{ role: "company_admin" }, { companyId: coB.id }, { company_id: coB.id }]) {
      expectError(await accept(invitee, { invitationId: id, ...extra }), 400, "VALIDATION_FAILED");
    }
    const ok = await accept(invitee, { invitationId: id });
    expect(ok.status).toBe(200);
    const m = store.state.memberships.find((x) => x.userId === invitee.id)!;
    expect(m).toMatchObject({ companyId: coA.id, role: "employee" });
  });

  it("joining Company A gives no access to Company B", async () => {
    const id = await invite(invitee.email);
    await accept(invitee, { invitationId: id });
    const res = await request(app)
      .get("/api/v1/company")
      .set("Authorization", await auth(invitee))
      .set("x-company-id", coB.id);
    expectError(res, 403, "TENANT_MISMATCH");
  });

  it("only the invited, confirmed email can see or accept it", async () => {
    const id = await invite(invitee.email);
    const stranger = store.addAuthUser("stranger@elsewhere.example");
    expectError(await preview(stranger, id), 403, "FORBIDDEN");
    expectError(await accept(stranger, { invitationId: id }), 403, "FORBIDDEN");

    // A token that CLAIMS the invited email but belongs to another account.
    const forged = `Bearer ${await tokenFor({ id: stranger.id, email: invitee.email })}`;
    const res = await request(app)
      .post("/api/v1/invitations/accept")
      .set("Authorization", forged)
      .send({ invitationId: id });
    expectError(res, 403, "FORBIDDEN");

    // The right address, not yet confirmed in Supabase Auth.
    const unconfirmedInvitee = store.addAuthUser("pending@acacia.example", { confirmed: false });
    const id2 = await invite(unconfirmedInvitee.email);
    expectError(await preview(unconfirmedInvitee, id2), 403, "FORBIDDEN");
    expectError(await accept(unconfirmedInvitee, { invitationId: id2 }), 403, "FORBIDDEN");

    expect(store.state.memberships.filter((m) => m.companyId === coA.id)).toHaveLength(1); // admin only
  });

  it("expired invitations are shown as expired and cannot be accepted", async () => {
    const id = await invite(invitee.email);
    store.state.invitations.find((i) => i.id === id)!.expiresAt = new Date(Date.now() - 1000);
    expect((await preview(invitee, id)).body.status).toBe("expired");
    expectError(await accept(invitee, { invitationId: id }), 404, "RESOURCE_NOT_FOUND");
  });

  it("revoked invitations are shown as revoked and cannot be accepted", async () => {
    const id = await invite(invitee.email);
    const del = await request(app)
      .delete(`/api/v1/company/invitations/${id}`)
      .set("Authorization", await auth(admin));
    expect(del.status).toBe(204);
    expect((await preview(invitee, id)).body.status).toBe("revoked");
    expectError(await accept(invitee, { invitationId: id }), 404, "RESOURCE_NOT_FOUND");
  });

  it("an invitation into a suspended company is unavailable", async () => {
    const id = await invite(invitee.email);
    coA.status = "suspended";
    expect((await preview(invitee, id)).body.status).toBe("unavailable");
    expectError(await accept(invitee, { invitationId: id }), 404, "RESOURCE_NOT_FOUND");
  });

  it("re-inviting a deactivated member reactivates them with the NEW invitation's role", async () => {
    const former = store.addUser("former@acacia.example");
    const old = store.addMembership(coA.id, former.id, "company_admin", "deactivated");
    const id = await invite(former.email, "employee");
    const res = await accept(former, { invitationId: id });
    expect(res.body).toMatchObject({ outcome: "reactivated", membershipId: old.id });
    expect(old).toMatchObject({ status: "active", role: "employee" });
  });

  it("unknown or malformed ids, and signed-out callers, are rejected", async () => {
    expectError(await preview(invitee, "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11"), 404, "RESOURCE_NOT_FOUND");
    expectError(await preview(invitee, "not-a-uuid"), 404, "RESOURCE_NOT_FOUND");
    expectError(await accept(invitee, { invitationId: "not-a-uuid" }), 400, "VALIDATION_FAILED");
    expectError(
      await request(app).get("/api/v1/invitations/6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11"),
      401,
      "UNAUTHENTICATED",
    );
    expectError(
      await request(app)
        .post("/api/v1/invitations/accept")
        .send({ invitationId: "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11" }),
      401,
      "UNAUTHENTICATED",
    );
  });
});
