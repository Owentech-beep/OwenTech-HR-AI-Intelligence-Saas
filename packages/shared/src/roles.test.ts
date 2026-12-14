import { describe, expect, it } from "vitest";
import {
  COMPANY_ROLES,
  PERMISSIONS,
  canAssignRole,
  canInviteRole,
  hasPermission,
  type CompanyRole,
  type Permission,
} from "./roles";

// Expected matrix mirrors Technical Spec §6. If this table changes, the spec must change first.
const EXPECTED: Record<CompanyRole, Permission[]> = {
  company_admin: [...PERMISSIONS],
  hr_manager: [
    "company.read",
    "members.read",
    "invitations.create",
    "invitations.revoke",
    "knowledge.read",
    "knowledge.manage",
    "assistant.use",
    "requests.create",
    "requests.manage",
    "usage.read",
  ],
  line_manager: ["company.read", "assistant.use", "requests.create"],
  employee: ["company.read", "assistant.use", "requests.create"],
};

describe("hasPermission", () => {
  for (const role of COMPANY_ROLES) {
    for (const permission of PERMISSIONS) {
      const expected = EXPECTED[role].includes(permission);
      it(`${role} ${expected ? "has" : "lacks"} ${permission}`, () => {
        expect(hasPermission(role, permission)).toBe(expected);
      });
    }
  }
});

describe("canInviteRole", () => {
  const on = { hrManagersCanInvite: true };
  const off = { hrManagersCanInvite: false };

  it("company admin can invite every role", () => {
    for (const target of COMPANY_ROLES) expect(canInviteRole("company_admin", target, off)).toBe(true);
  });

  it("hr manager invites only line managers and employees, and only when allowed", () => {
    expect(canInviteRole("hr_manager", "employee", on)).toBe(true);
    expect(canInviteRole("hr_manager", "line_manager", on)).toBe(true);
    expect(canInviteRole("hr_manager", "hr_manager", on)).toBe(false);
    expect(canInviteRole("hr_manager", "company_admin", on)).toBe(false);
    expect(canInviteRole("hr_manager", "employee", off)).toBe(false);
  });

  it("line managers and employees cannot invite", () => {
    for (const target of COMPANY_ROLES) {
      expect(canInviteRole("line_manager", target, on)).toBe(false);
      expect(canInviteRole("employee", target, on)).toBe(false);
    }
  });
});

describe("canAssignRole", () => {
  it("only company admins change roles", () => {
    expect(canAssignRole("company_admin", "company_admin")).toBe(true);
    expect(canAssignRole("company_admin", "employee")).toBe(true);
    expect(canAssignRole("hr_manager", "employee")).toBe(false);
    expect(canAssignRole("employee", "employee")).toBe(false);
  });
});
