import { describe, expect, it } from "vitest";
import { assertDevProject } from "../scripts/e2e/dev-project-guard";

const DEV = "abcdefghij0123456789";
const OTHER = "zyxwvutsrq9876543210";

const devEnv = {
  E2E_SUPABASE_PROJECT_REF: DEV,
  SUPABASE_URL: `https://${DEV}.supabase.co`,
  VITE_SUPABASE_URL: `https://${DEV}.supabase.co`,
  DATABASE_URL: `postgresql://app_api_login.${DEV}@aws-0-eu-west-1.pooler.supabase.com:6543/postgres`,
  MIGRATION_DATABASE_URL: `postgresql://postgres@db.${DEV}.supabase.co:5432/postgres`,
};

describe("assertDevProject (E2E fence, fail-closed)", () => {
  it("accepts settings that all point at the named dev project (pooler or direct database URL)", () => {
    expect(() => assertDevProject(devEnv)).not.toThrow();
  });

  it("refuses when the dev project isn't named", () => {
    expect(() => assertDevProject({ ...devEnv, E2E_SUPABASE_PROJECT_REF: undefined })).toThrow(
      /set E2E_SUPABASE_PROJECT_REF/,
    );
    expect(() => assertDevProject({ ...devEnv, E2E_SUPABASE_PROJECT_REF: "not-a-ref" })).toThrow(
      /set E2E_SUPABASE_PROJECT_REF/,
    );
  });

  it("refuses another project's keys even with NODE_ENV=development, naming the setting but not its value", () => {
    const staging = {
      ...devEnv,
      NODE_ENV: "development",
      SUPABASE_URL: `https://${OTHER}.supabase.co`,
      DATABASE_URL: `postgresql://app_api_login.${OTHER}@aws-0-eu-west-1.pooler.supabase.com:6543/postgres`,
    };
    let message = "";
    try {
      assertDevProject(staging);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/SUPABASE_URL, DATABASE_URL/);
    expect(message).not.toContain(OTHER);
  });

  it("refuses a database URL that names no Supabase project", () => {
    expect(() =>
      assertDevProject({
        ...devEnv,
        MIGRATION_DATABASE_URL: "postgresql://postgres@localhost:5432/postgres",
      }),
    ).toThrow(/MIGRATION_DATABASE_URL/);
  });

  it("still refuses NODE_ENV=staging/production outright", () => {
    expect(() => assertDevProject({ ...devEnv, NODE_ENV: "production" })).toThrow(/staging\/production/);
  });
});
