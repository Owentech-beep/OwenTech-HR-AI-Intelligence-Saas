import { describe, expect, it } from "vitest";
import {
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
