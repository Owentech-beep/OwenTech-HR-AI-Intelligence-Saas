import { describe, expect, it } from "vitest";
import {
  acceptInvitationRequestSchema,
  acceptInvitationResponseSchema,
  invitationPreviewSchema,
  createCompanyRequestSchema,
  createInvitationRequestSchema,
  updateCompanyRequestSchema,
  updateMemberRequestSchema,
} from "./tenancy";

describe("request schemas reject client-supplied tenant ids", () => {
  it("invitation with company_id is rejected", () => {
    const r = createInvitationRequestSchema.safeParse({
      email: "a@example.com",
      role: "employee",
      company_id: "00000000-0000-0000-0000-000000000000",
    });
    expect(r.success).toBe(false);
  });

  it("company update with companyId is rejected", () => {
    expect(updateCompanyRequestSchema.safeParse({ name: "Acme", companyId: "x" }).success).toBe(false);
  });
});

describe("createInvitationRequestSchema", () => {
  it("lower-cases email", () => {
    expect(createInvitationRequestSchema.parse({ email: "Jo@Example.COM", role: "employee" }).email).toBe(
      "jo@example.com",
    );
  });

  it("rejects platform_owner as a role", () => {
    expect(
      createInvitationRequestSchema.safeParse({ email: "a@example.com", role: "platform_owner" }).success,
    ).toBe(false);
  });
});

describe("updateMemberRequestSchema", () => {
  it("requires role or status", () => {
    expect(updateMemberRequestSchema.safeParse({}).success).toBe(false);
    expect(updateMemberRequestSchema.safeParse({ status: "deactivated" }).success).toBe(true);
  });
});

describe("createCompanyRequestSchema", () => {
  it("defaults timezone to Africa/Johannesburg", () => {
    const parsed = createCompanyRequestSchema.parse({
      name: "Acme Logistics",
      slug: "acme-logistics",
      firstAdminEmail: "owner@acme.test",
    });
    expect(parsed.timezone).toBe("Africa/Johannesburg");
  });

  it("rejects bad slugs", () => {
    expect(
      createCompanyRequestSchema.safeParse({ name: "Acme", slug: "Acme Co!", firstAdminEmail: "a@acme.test" })
        .success,
    ).toBe(false);
  });
});

describe("invitation acceptance contracts", () => {
  const id = "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11";

  it("accept takes the invitation id and nothing else (no role or company)", () => {
    expect(acceptInvitationRequestSchema.safeParse({ invitationId: id }).success).toBe(true);
    for (const extra of [{ role: "company_admin" }, { companyId: id }, { company_id: id }]) {
      expect(acceptInvitationRequestSchema.safeParse({ invitationId: id, ...extra }).success).toBe(false);
    }
    expect(acceptInvitationRequestSchema.safeParse({ invitationId: "nope" }).success).toBe(false);
  });

  it("preview has a closed set of statuses and a company role", () => {
    const ok = {
      invitationId: id,
      companyName: "Acacia Logistics",
      role: "employee",
      status: "pending",
      expiresAt: "2026-12-19T10:00:00.000Z",
      acceptedByMe: false,
      alreadyMember: false,
    };
    expect(invitationPreviewSchema.safeParse(ok).success).toBe(true);
    expect(invitationPreviewSchema.safeParse({ ...ok, status: "approved" }).success).toBe(false);
    expect(invitationPreviewSchema.safeParse({ ...ok, role: "platform_owner" }).success).toBe(false);
  });

  it("accept response outcomes are a closed set", () => {
    const ok = { companyId: id, membershipId: id, outcome: "created" };
    expect(acceptInvitationResponseSchema.safeParse(ok).success).toBe(true);
    expect(acceptInvitationResponseSchema.safeParse({ ...ok, outcome: "promoted" }).success).toBe(false);
  });
});
