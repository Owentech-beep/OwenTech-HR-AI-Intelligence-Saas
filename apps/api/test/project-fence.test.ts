import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAllowedTarget,
  refOfSupabaseUrl,
  stagingRefFromConfig,
  targetOfDatabaseUrl,
} from "../../../scripts/lib/project-fence.mjs";

const DEV = "abcdefghij0123456789";
const STAGING = "stagingref0123456789";
const PROD = "zyxwvutsrq9876543210";

const on = (ref: string) => ({
  SUPABASE_URL: `https://${ref}.supabase.co`,
  VITE_SUPABASE_URL: `https://${ref}.supabase.co`,
  DATABASE_URL: `postgresql://app_api_login.${ref}@aws-0-eu-west-1.pooler.supabase.com:6543/postgres`,
  MIGRATION_DATABASE_URL: `postgresql://postgres@db.${ref}.supabase.co:5432/postgres`,
});
const fence = (env: Record<string, string | undefined>, stagingRef: string | null = STAGING) =>
  assertAllowedTarget(env, { script: "db:migrate", stagingRef });
const messageOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("project fence for the database scripts (M10)", () => {
  it("allows the dev project named in E2E_SUPABASE_PROJECT_REF", () => {
    expect(fence({ ...on(DEV), E2E_SUPABASE_PROJECT_REF: DEV })).toBe("dev");
  });

  it("allows the staging project from deploy/staging.json, with or without the dev ref set", () => {
    expect(fence(on(STAGING))).toBe("staging");
    expect(fence({ ...on(STAGING), E2E_SUPABASE_PROJECT_REF: DEV })).toBe("staging");
  });

  it("allows CI's throwaway localhost database", () => {
    expect(fence({ MIGRATION_DATABASE_URL: "postgres://postgres:ci@localhost:5432/postgres" })).toBe("local");
  });

  it("refuses any other project (e.g. production), even with NODE_ENV=development, without echoing values", () => {
    const msg = messageOf(() =>
      fence({ ...on(PROD), NODE_ENV: "development", E2E_SUPABASE_PROJECT_REF: DEV }),
    );
    expect(msg).toMatch(/refusing to run.*neither the dev project.*nor staging/);
    expect(msg).not.toContain(PROD);
  });

  it("refuses a mix of projects, naming the settings", () => {
    const mixed = {
      ...on(DEV),
      E2E_SUPABASE_PROJECT_REF: DEV,
      MIGRATION_DATABASE_URL: on(PROD).MIGRATION_DATABASE_URL,
    };
    const msg = messageOf(() => fence(mixed));
    expect(msg).toMatch(
      /different places: MIGRATION_DATABASE_URL, DATABASE_URL, SUPABASE_URL, VITE_SUPABASE_URL/,
    );
    expect(msg).not.toContain(PROD);
    const localWithSupabase = {
      ...on(DEV),
      E2E_SUPABASE_PROJECT_REF: DEV,
      MIGRATION_DATABASE_URL: "postgres://localhost/x",
    };
    expect(() => fence(localWithSupabase)).toThrow(/different places/);
  });

  it("asks for the dev ref when neither dev nor staging is known", () => {
    expect(() => fence(on(DEV), null)).toThrow(/Set E2E_SUPABASE_PROJECT_REF/);
  });

  it("refuses NODE_ENV=production, missing database settings, and URLs it can't place", () => {
    expect(() => fence({ ...on(STAGING), NODE_ENV: "production" })).toThrow(/NODE_ENV=production/);
    expect(() => fence({ SUPABASE_URL: on(STAGING).SUPABASE_URL })).toThrow(/MIGRATION_DATABASE_URL/);
    expect(() => fence({ DATABASE_URL: "postgresql://postgres@db.example.test:5432/postgres" })).toThrow(
      /DATABASE_URL/,
    );
    // A pooler-style user on a host that isn't Supabase's pooler is not trusted.
    expect(() =>
      fence({ DATABASE_URL: `postgresql://app_api_login.${STAGING}@evil.example.test/postgres` }),
    ).toThrow(/don't point at a Supabase project/);
  });
});

describe("project fence helpers", () => {
  it("reads project refs from Supabase and database URLs", () => {
    expect(refOfSupabaseUrl(`https://${DEV}.supabase.co`)).toBe(DEV);
    expect(refOfSupabaseUrl("https://replace-me.supabase.co")).toBeNull();
    expect(targetOfDatabaseUrl(on(DEV).DATABASE_URL)).toEqual({ ref: DEV });
    expect(targetOfDatabaseUrl(on(DEV).MIGRATION_DATABASE_URL)).toEqual({ ref: DEV });
    expect(targetOfDatabaseUrl("postgres://u@127.0.0.1:5432/x")).toEqual({ local: true });
    expect(targetOfDatabaseUrl("not a url")).toBeNull();
  });

  it("takes the staging ref from deploy/staging.json, and none while it holds the placeholder", () => {
    const dir = mkdtempSync(join(tmpdir(), "fence-"));
    const file = join(dir, "staging.json");
    writeFileSync(file, JSON.stringify({ supabaseUrl: `https://${STAGING}.supabase.co` }));
    expect(stagingRefFromConfig(file)).toBe(STAGING);
    writeFileSync(file, JSON.stringify({ supabaseUrl: "https://replace-me.supabase.co" }));
    expect(stagingRefFromConfig(file)).toBeNull();
    expect(stagingRefFromConfig(join(dir, "missing.json"))).toBeNull();
  });
});
