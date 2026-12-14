import { describe, expect, it } from "vitest";
import { alertConfigProblem, alertsConfigured, loadEnv } from "./env";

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
