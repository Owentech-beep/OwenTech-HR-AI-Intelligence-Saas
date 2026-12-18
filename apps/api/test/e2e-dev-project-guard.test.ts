import { describe, expect, it } from "vitest";
import {
  assertDevProject,
  assertE2ETarget,
  assertStagingProject,
  stagingRefFromConfig,
} from "../scripts/e2e/dev-project-guard";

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

describe("assertStagingProject (M10 staging journeys, fail-closed)", () => {
  const STAGING = "stagingref0123456789";
  const stagingEnv = {
    E2E_TARGET: "staging",
    GITHUB_ACTIONS: "true",
    SUPABASE_URL: `https://${STAGING}.supabase.co`,
    MIGRATION_DATABASE_URL: `postgresql://postgres.${STAGING}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`,
  };

  it("accepts the staging project inside GitHub Actions", () => {
    expect(() => assertStagingProject(stagingEnv, STAGING)).not.toThrow();
  });

  it("refuses to run from a computer", () => {
    expect(() => assertStagingProject({ ...stagingEnv, GITHUB_ACTIONS: undefined }, STAGING)).toThrow(
      /only in GitHub Actions/,
    );
  });

  it("refuses the dev project, or any other, without printing values", () => {
    let message = "";
    try {
      assertStagingProject({ ...stagingEnv, SUPABASE_URL: `https://${DEV}.supabase.co` }, STAGING);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/SUPABASE_URL/);
    expect(message).not.toContain(DEV);
    expect(() =>
      assertStagingProject({ ...stagingEnv, MIGRATION_DATABASE_URL: devEnv.MIGRATION_DATABASE_URL }, STAGING),
    ).toThrow(/MIGRATION_DATABASE_URL/);
    expect(() => assertStagingProject({ ...stagingEnv, E2E_SUPABASE_PROJECT_REF: DEV }, STAGING)).toThrow(
      /must not be set/,
    );
  });

  it("refuses without E2E_TARGET=staging, and assertE2ETarget keeps dev as the default", () => {
    expect(() => assertStagingProject({ ...stagingEnv, E2E_TARGET: undefined }, STAGING)).toThrow(
      /E2E_TARGET=staging/,
    );
    expect(assertE2ETarget(devEnv)).toBe("dev");
    expect(() => assertE2ETarget({ ...devEnv, E2E_TARGET: "production" })).toThrow(/E2E_TARGET/);
  });

  it("reads the staging project from deploy/staging.json", () => {
    expect(stagingRefFromConfig()).toMatch(/^[a-z0-9]{20}$/);
  });
});
