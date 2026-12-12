import { describe, expect, it } from "vitest";
import { createDatabase, loginRoleVerdict, toLoginRoleInfo } from "./client";

describe("createDatabase", () => {
  // Guards against the driver failing to load (e.g. drizzle-orm unable to resolve `postgres`), which would
  // otherwise only show up when the server starts. postgres.js connects lazily, so nothing is contacted.
  it("loads the driver and builds a client without connecting", async () => {
    const db = createDatabase("postgres://user:pass@127.0.0.1:1/none");
    expect(typeof db.transaction).toBe("function");
    await db.close();
  });
});

describe("loginRoleVerdict (security review M2)", () => {
  const safe = { name: "app_api_login", superuser: false, bypassRls: false, canBecomeApi: true };
  const owner = { name: "postgres", superuser: false, bypassRls: true, canBecomeApi: true };

  it("accepts the restricted app_api_login role everywhere", () => {
    for (const env of ["development", "test", "staging", "production"]) {
      expect(loginRoleVerdict(safe, env)).toEqual({ level: "ok" });
    }
  });

  it("refuses a role that bypasses RLS in staging and production", () => {
    expect(loginRoleVerdict(owner, "production").level).toBe("refuse");
    expect(loginRoleVerdict(owner, "staging").level).toBe("refuse");
    expect(loginRoleVerdict({ ...safe, superuser: true }, "production").level).toBe("refuse");
  });

  it("only warns about it in development", () => {
    expect(loginRoleVerdict(owner, "development").level).toBe("warn");
  });

  it("refuses everywhere when the role cannot become app_api (nothing would work)", () => {
    expect(loginRoleVerdict({ ...safe, canBecomeApi: false }, "development").level).toBe("refuse");
  });

  it("reads pg_roles rows", () => {
    expect(
      toLoginRoleInfo([{ name: "app_api_login", superuser: false, bypass_rls: false, can_become_api: true }]),
    ).toEqual(safe);
    expect(() => toLoginRoleInfo([])).toThrow();
  });
});
