import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

/**
 * M2 cross-tenant attack suite (plan §8, threat model T1/T3). A user of Company A tries to reach Company B's
 * company, members, invitations, platform operations, audit and subscriptions through the path, query,
 * body and header. Every attempt must be denied and B's data must be unchanged and never echoed back.
 *
 * The same scenarios run against the in-memory store (npm test) and the real dev database with RLS
 * (npm run test:integration), via the `IsolationEnv` adapter.
 */
export interface IsolationEnv {
  app: Express;
  /** Bearer tokens */
  aAdmin: string;
  aEmployee: string;
  coA: { id: string; name: string };
  coB: { id: string; name: string; slug: string };
  bMembershipId: string;
  bInvitationId: string;
  bInvitationEmail: string;
  /** Read-back of B's state as the database owner (or fake), to prove nothing changed. */
  inspectB(): Promise<{
    name: string;
    status: string;
    adminRole: string;
    invitationStatus: string;
    memberCount: number;
  }>;
  teardown(): Promise<void>;
}

export function defineIsolationSuite(label: string, setup: () => Promise<IsolationEnv | null>) {
  describe(`tenant isolation (M2) — ${label}`, () => {
    let env: IsolationEnv | null = null;
    let before: Awaited<ReturnType<IsolationEnv["inspectB"]>>;

    beforeAll(async () => {
      env = await setup();
      if (env) before = await env.inspectB();
    });
    afterAll(async () => {
      await env?.teardown();
    });

    const e = () => env!;
    const leaksB = (res: request.Response) => {
      const text = JSON.stringify(res.body ?? "");
      return text.includes(e().coB.id) || text.includes(e().coB.name) || text.includes(e().coB.slug);
    };
    const denied = (res: request.Response, status: number, code: string) => {
      expect(res.status).toBe(status);
      expect(res.body?.error?.code).toBe(code);
      // A TENANT_MISMATCH body must not echo B's identifiers.
      expect(leaksB(res)).toBe(false);
    };

    describe("company", () => {
      it("header x-company-id = B → 403 TENANT_MISMATCH", async () => {
        denied(
          await request(e().app)
            .get("/api/v1/company")
            .set("Authorization", e().aAdmin)
            .set("x-company-id", e().coB.id),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("query ?company_id=B / ?companyId=B → 403", async () => {
        denied(
          await request(e().app)
            .get(`/api/v1/company?company_id=${e().coB.id}`)
            .set("Authorization", e().aAdmin),
          403,
          "TENANT_MISMATCH",
        );
        denied(
          await request(e().app)
            .get(`/api/v1/company?companyId=${e().coB.id}`)
            .set("Authorization", e().aAdmin),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("PATCH with body companyId = B → 403 and B unchanged", async () => {
        denied(
          await request(e().app)
            .patch("/api/v1/company")
            .set("Authorization", e().aAdmin)
            .send({ companyId: e().coB.id, name: "Pwned Co" }),
          403,
          "TENANT_MISMATCH",
        );
        denied(
          await request(e().app)
            .patch("/api/v1/company")
            .set("Authorization", e().aAdmin)
            .set("x-company-id", e().coB.id)
            .send({ name: "Pwned Co" }),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("own company still works and returns only A", async () => {
        const res = await request(e().app).get("/api/v1/company").set("Authorization", e().aAdmin);
        expect(res.status).toBe(200);
        expect(res.body.id).toBe(e().coA.id);
        expect(leaksB(res)).toBe(false);
      });
    });

    describe("members", () => {
      it("list with header/query/body pointing at B → 403", async () => {
        denied(
          await request(e().app)
            .get("/api/v1/company/members")
            .set("Authorization", e().aAdmin)
            .set("x-company-id", e().coB.id),
          403,
          "TENANT_MISMATCH",
        );
        denied(
          await request(e().app)
            .get(`/api/v1/company/members?company_id=${e().coB.id}`)
            .set("Authorization", e().aAdmin),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("own list contains no B members", async () => {
        const res = await request(e().app).get("/api/v1/company/members").set("Authorization", e().aAdmin);
        expect(res.status).toBe(200);
        expect(res.body.members.map((m: { membershipId: string }) => m.membershipId)).not.toContain(
          e().bMembershipId,
        );
      });
      it("PATCH B's membership id via path → 404 and B unchanged", async () => {
        denied(
          await request(e().app)
            .patch(`/api/v1/company/members/${e().bMembershipId}`)
            .set("Authorization", e().aAdmin)
            .send({ role: "employee" }),
          404,
          "RESOURCE_NOT_FOUND",
        );
        denied(
          await request(e().app)
            .patch(`/api/v1/company/members/${e().bMembershipId}`)
            .set("Authorization", e().aAdmin)
            .send({ status: "deactivated" }),
          404,
          "RESOURCE_NOT_FOUND",
        );
      });
      it("PATCH with body company_id = B → 403", async () => {
        denied(
          await request(e().app)
            .patch(`/api/v1/company/members/${e().bMembershipId}`)
            .set("Authorization", e().aAdmin)
            .send({ role: "employee", company_id: e().coB.id }),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("A's employee cannot list members at all → 403 FORBIDDEN", async () => {
        denied(
          await request(e().app).get("/api/v1/company/members").set("Authorization", e().aEmployee),
          403,
          "FORBIDDEN",
        );
      });
    });

    describe("invitations", () => {
      it("create with header/body naming B → 403", async () => {
        denied(
          await request(e().app)
            .post("/api/v1/company/invitations")
            .set("Authorization", e().aAdmin)
            .set("x-company-id", e().coB.id)
            .send({ email: "intruder@example.com", role: "company_admin" }),
          403,
          "TENANT_MISMATCH",
        );
        denied(
          await request(e().app)
            .post("/api/v1/company/invitations")
            .set("Authorization", e().aAdmin)
            .send({ email: "intruder@example.com", role: "company_admin", company_id: e().coB.id }),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("revoke B's invitation via path → 404 and B's invitation still pending", async () => {
        denied(
          await request(e().app)
            .delete(`/api/v1/company/invitations/${e().bInvitationId}`)
            .set("Authorization", e().aAdmin),
          404,
          "RESOURCE_NOT_FOUND",
        );
        denied(
          await request(e().app)
            .delete(`/api/v1/company/invitations/${e().bInvitationId}?companyId=${e().coB.id}`)
            .set("Authorization", e().aAdmin),
          403,
          "TENANT_MISMATCH",
        );
      });
      it("accepting B's invitation addressed to someone else → 403, no membership created", async () => {
        const res = await request(e().app)
          .post("/api/v1/invitations/accept")
          .set("Authorization", e().aAdmin)
          .send({ invitationId: e().bInvitationId });
        denied(res, 403, "FORBIDDEN");
        const me = await request(e().app).get("/api/v1/me").set("Authorization", e().aAdmin);
        expect(me.body.memberships.map((m: { company: { id: string } }) => m.company.id)).toEqual([
          e().coA.id,
        ]);
      });
    });

    describe("platform operations", () => {
      it("A's admin cannot list, create, suspend or reactivate companies", async () => {
        denied(
          await request(e().app).get("/api/v1/platform/companies").set("Authorization", e().aAdmin),
          403,
          "FORBIDDEN",
        );
        denied(
          await request(e().app)
            .post(`/api/v1/platform/companies/${e().coB.id}/suspend`)
            .set("Authorization", e().aAdmin)
            .send({ reason: "hostile" }),
          403,
          "FORBIDDEN",
        );
        denied(
          await request(e().app)
            .post(`/api/v1/platform/companies/${e().coB.id}/reactivate`)
            .set("Authorization", e().aAdmin)
            .send({}),
          403,
          "FORBIDDEN",
        );
        denied(
          await request(e().app)
            .post("/api/v1/platform/companies")
            .set("Authorization", e().aAdmin)
            .send({ name: "Shadow Co", slug: "shadow-co", firstAdminEmail: "x@example.com" }),
          403,
          "FORBIDDEN",
        );
      });
    });

    describe("audit and subscriptions", () => {
      it("are not exposed through any M2 route", async () => {
        for (const path of [
          "/api/v1/company/audit",
          "/api/v1/audit",
          "/api/v1/company/subscription",
          "/api/v1/subscriptions",
        ]) {
          const res = await request(e().app)
            .get(`${path}?companyId=${e().coB.id}`)
            .set("Authorization", e().aAdmin);
          expect(res.status).toBe(404);
          expect(leaksB(res)).toBe(false);
        }
      });
    });

    it("Company B is unchanged after every attack", async () => {
      expect(await e().inspectB()).toEqual(before);
    });
  });
}
