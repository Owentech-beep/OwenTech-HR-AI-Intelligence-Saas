import { describe, expect, it } from "vitest";
import { AUDIT_METADATA_ALLOWLIST, prepareAuditEvent, sanitizeAuditMetadata } from "./audit";

describe("audit metadata allowlist", () => {
  it("keeps only the keys allowed for the action", () => {
    expect(
      sanitizeAuditMetadata("membership.role_changed", {
        fromRole: "employee",
        toRole: "hr_manager",
        note: "x",
      }),
    ).toEqual({ fromRole: "employee", toRole: "hr_manager" });
  });

  it("drops everything for an action with an empty allowlist", () => {
    expect(sanitizeAuditMetadata("platform.companies_listed", { anything: 1 })).toEqual({});
  });

  it("drops email addresses and tokens even under an allowed key", () => {
    expect(
      sanitizeAuditMetadata("company.suspended", { reason: "contact ann@example.com", fromStatus: "active" }),
    ).toEqual({ fromStatus: "active" });
    expect(
      sanitizeAuditMetadata("company.suspended", {
        reason: "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig",
      }),
    ).toEqual({});
    expect(
      sanitizeAuditMetadata("company.created", { slug: "sb_secret_abcdefghijklmnopqrstuvwxyz" }),
    ).toEqual({});
  });

  it("drops nested objects and truncates long strings", () => {
    const out = sanitizeAuditMetadata("company.suspended", {
      reason: "r".repeat(500),
      fromStatus: { nested: 1 },
    });
    expect(out).toEqual({ reason: "r".repeat(200) });
  });

  it("keeps arrays of short strings only", () => {
    expect(sanitizeAuditMetadata("company.updated", { fields: ["name", 3, { x: 1 }, "timezone"] })).toEqual({
      fields: ["name", "timezone"],
    });
  });

  it("does not trust inherited keys", () => {
    const meta = Object.create({ role: "company_admin" }) as Record<string, unknown>;
    expect(sanitizeAuditMetadata("invitation.created", meta)).toEqual({});
  });

  it("only stores UUID target ids", () => {
    expect(prepareAuditEvent({ action: "invitation.revoked", targetId: "drop table x" }).targetId).toBeNull();
  });

  it("allowlists never include obviously sensitive key names", () => {
    const all = Object.values(AUDIT_METADATA_ALLOWLIST).flat() as string[];
    for (const key of all) expect(key).not.toMatch(/email|token|password|secret|key|phone/i);
  });
});
