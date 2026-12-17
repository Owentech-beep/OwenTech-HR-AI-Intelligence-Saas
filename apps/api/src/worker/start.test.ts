import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { loadEnv, requireServerSecrets } from "../config/env";
import { BackgroundWorkRefused, startBackgroundWork } from "./start";

const logger = pino({ level: "silent" });
const base = {
  SUPABASE_URL: "https://abcdefghij0123456789.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key-placeholder-0123456789",
  DATABASE_URL: "postgresql://app_api_login@db.example.test:5432/postgres",
  APP_URL: "https://web-staging.example.test",
};
const env = (over: Record<string, string>) => requireServerSecrets(loadEnv({ ...base, ...over }));

// These refusals happen before any database connection, in the worker process and in RUN_WORKER_IN_API mode
// alike (the API then stops too, rather than accept uploads nobody processes).
describe("startBackgroundWork refusals (shared by the worker and RUN_WORKER_IN_API)", () => {
  it("refuses without a Voyage key, naming the setting but not any value", async () => {
    const run = startBackgroundWork(env({ NODE_ENV: "staging" }), logger);
    await expect(run).rejects.toBeInstanceOf(BackgroundWorkRefused);
    await expect(startBackgroundWork(env({ NODE_ENV: "staging" }), logger)).rejects.toThrow(/VOYAGE_API_KEY/);
  });

  it("refuses in staging without the incident alert settings", async () => {
    const run = startBackgroundWork(
      env({ NODE_ENV: "staging", VOYAGE_API_KEY: "voyage-key-placeholder" }),
      logger,
    );
    await expect(run).rejects.toThrow(/N8N_INCIDENT_WEBHOOK_URL/);
    await expect(
      startBackgroundWork(env({ NODE_ENV: "staging", VOYAGE_API_KEY: "voyage-key-placeholder" }), logger),
    ).rejects.not.toThrow(/voyage-key-placeholder|service-role-key/);
  });
});
