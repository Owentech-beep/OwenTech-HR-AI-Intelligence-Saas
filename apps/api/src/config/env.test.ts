import { describe, expect, it } from "vitest";
import { alertConfigProblem, alertsConfigured, loadEnv, requireServerSecrets } from "./env";

describe("loadEnv", () => {
  it("applies safe defaults", () => {
    const env = loadEnv({});
    expect(env).toMatchObject({ NODE_ENV: "development", PORT: 3000, APP_URL: "http://localhost:5173" });
  });

  it("coerces PORT from a string", () => {
    expect(loadEnv({ PORT: "8080" }).PORT).toBe(8080);
  });

  it("reports invalid variable names without echoing their values", () => {
    expect(() => loadEnv({ APP_URL: "not-a-url-secret-value" })).toThrow(/APP_URL/);
    try {
      loadEnv({ APP_URL: "not-a-url-secret-value" });
    } catch (e) {
      expect((e as Error).message).not.toContain("secret-value");
    }
  });
});

describe("alert settings (M8)", () => {
  const SECRET = "x".repeat(32);
  const env = (over: Record<string, string>) => loadEnv({ ...over } as NodeJS.ProcessEnv);

  it("lets development run without alerts, but not staging or production", () => {
    expect(alertConfigProblem(env({ NODE_ENV: "development" }))).toBeNull();
    expect(alertsConfigured(env({ NODE_ENV: "development" }))).toBe(false);
    expect(alertConfigProblem(env({ NODE_ENV: "staging" }))).toMatch(/N8N_INCIDENT_WEBHOOK_URL/);
    expect(
      alertConfigProblem(
        env({ NODE_ENV: "production", N8N_INCIDENT_WEBHOOK_URL: "", N8N_WEBHOOK_SHARED_SECRET: "" }),
      ),
    ).toMatch(/not set/);
  });

  it("needs both values, and https outside development", () => {
    expect(alertConfigProblem(env({ N8N_INCIDENT_WEBHOOK_URL: "http://localhost:5678/webhook/x" }))).toMatch(
      /N8N_WEBHOOK_SHARED_SECRET/,
    );
    expect(
      alertsConfigured(
        env({
          N8N_INCIDENT_WEBHOOK_URL: "http://localhost:5678/webhook/x",
          N8N_WEBHOOK_SHARED_SECRET: SECRET,
        }),
      ),
    ).toBe(true);
    expect(
      alertConfigProblem(
        env({
          NODE_ENV: "staging",
          N8N_INCIDENT_WEBHOOK_URL: "http://n8n.example.test/x",
          N8N_WEBHOOK_SHARED_SECRET: SECRET,
        }),
      ),
    ).toMatch(/https/);
  });

  it("rejects a short secret without printing it", () => {
    expect(() => env({ N8N_WEBHOOK_SHARED_SECRET: "too-short" })).toThrow(/N8N_WEBHOOK_SHARED_SECRET/);
    expect(() => env({ N8N_WEBHOOK_SHARED_SECRET: "too-short" })).not.toThrow(/too-short/);
  });
});

describe("deployed servers need https (M10)", () => {
  const base = {
    SUPABASE_URL: "https://abcdefghij0123456789.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key-placeholder-0123456789",
    DATABASE_URL: "postgresql://app_api_login@db.example.test:5432/postgres",
    APP_URL: "https://web-staging.example.test",
  };

  it("accepts https addresses in staging and production", () => {
    for (const NODE_ENV of ["staging", "production"]) {
      expect(() => requireServerSecrets(loadEnv({ ...base, NODE_ENV }))).not.toThrow();
    }
  });

  it("refuses a plain-http web address or Supabase URL in staging, naming the setting but not its value", () => {
    const run = (over: Record<string, string>) => () =>
      requireServerSecrets(loadEnv({ ...base, NODE_ENV: "staging", ...over }));
    expect(run({ APP_URL: "http://web-staging.example.test" })).toThrow(/staging: APP_URL$/);
    expect(run({ SUPABASE_URL: "http://supabase.example.test" })).toThrow(/SUPABASE_URL/);
    expect(run({ APP_URL: "http://web-staging.example.test" })).not.toThrow(/example\.test/);
  });

  it("still allows http://localhost in development", () => {
    expect(() =>
      requireServerSecrets(loadEnv({ ...base, NODE_ENV: "development", APP_URL: "http://localhost:5173" })),
    ).not.toThrow();
  });
});

describe("RUN_WORKER_IN_API (M10, staging on Render's free plan)", () => {
  const base = {
    SUPABASE_URL: "https://abcdefghij0123456789.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key-placeholder-0123456789",
    DATABASE_URL: "postgresql://app_api_login@db.example.test:5432/postgres",
    APP_URL: "https://web-staging.example.test",
  };

  it("is off unless set to exactly true", () => {
    expect(loadEnv({}).RUN_WORKER_IN_API).toBe(false);
    expect(loadEnv({ RUN_WORKER_IN_API: "" }).RUN_WORKER_IN_API).toBe(false);
    expect(loadEnv({ RUN_WORKER_IN_API: "false" }).RUN_WORKER_IN_API).toBe(false);
    expect(loadEnv({ RUN_WORKER_IN_API: "true" }).RUN_WORKER_IN_API).toBe(true);
    expect(() => loadEnv({ RUN_WORKER_IN_API: "yes" })).toThrow(/RUN_WORKER_IN_API/);
  });

  it("is allowed in staging but refused in production", () => {
    const run = (NODE_ENV: string) => () =>
      requireServerSecrets(loadEnv({ ...base, NODE_ENV, RUN_WORKER_IN_API: "true" }));
    expect(run("staging")).not.toThrow();
    expect(run("production")).toThrow(/staging only/);
  });
});

describe("records retention (M10)", () => {
  it("defaults to 36 months and never accepts less", () => {
    const env = loadEnv({});
    expect([env.HR_REQUEST_RETENTION_MONTHS, env.AUDIT_RETENTION_MONTHS]).toEqual([36, 36]);
    expect(loadEnv({ HR_REQUEST_RETENTION_MONTHS: "60" }).HR_REQUEST_RETENTION_MONTHS).toBe(60);
    for (const bad of ["35", "12", "0", "121", "3.5"]) {
      expect(() => loadEnv({ HR_REQUEST_RETENTION_MONTHS: bad }), bad).toThrow(/HR_REQUEST_RETENTION_MONTHS/);
      expect(() => loadEnv({ AUDIT_RETENTION_MONTHS: bad }), bad).toThrow(/AUDIT_RETENTION_MONTHS/);
    }
  });
});
