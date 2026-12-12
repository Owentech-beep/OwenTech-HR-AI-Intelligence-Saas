import { describe, expect, it } from "vitest";
import { wouldRemoveLastAdmin } from "./service";

const admin = { membershipId: "a", role: "company_admin" as const, status: "active" as const };

describe("last-admin rule", () => {
  it("blocks demoting the only active admin", () => {
    expect(wouldRemoveLastAdmin(admin, { role: "hr_manager" }, ["a"])).toBe(true);
  });

  it("blocks deactivating the only active admin", () => {
    expect(wouldRemoveLastAdmin(admin, { status: "deactivated" }, ["a"])).toBe(true);
  });

  it("allows it when another active admin remains", () => {
    expect(wouldRemoveLastAdmin(admin, { role: "employee" }, ["a", "b"])).toBe(false);
  });

  it("allows no-op changes to the last admin", () => {
    expect(wouldRemoveLastAdmin(admin, { role: "company_admin", status: "active" }, ["a"])).toBe(false);
  });

  it("ignores non-admin targets and already-deactivated admins", () => {
    expect(wouldRemoveLastAdmin({ ...admin, role: "employee" }, { status: "deactivated" }, ["a"])).toBe(
      false,
    );
    expect(wouldRemoveLastAdmin({ ...admin, status: "deactivated" }, { role: "employee" }, [])).toBe(false);
  });
});
