import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

/**
 * M9 end-to-end journeys (Technical Spec §16), run locally against the DEV project: `npm run test:e2e`.
 * Starts its own API + worker (apps/api/scripts/e2e-stack.ts: stand-in AI, no emails) on port 3100 and the
 * built web app (with its CSP) on 5174, so it never uses your normal `npm run dev` ports. Stop `npm run dev` first (setup checks).
 * Secrets come from the repo-root .env (loaded here, never printed).
 */
const root = resolve(import.meta.dirname, "../..");
const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const OUTBOX_DIR = process.env.E2E_OUTBOX_DIR ?? join(tmpdir(), "owentech-e2e-outbox");
process.env.E2E_OUTBOX_DIR = OUTBOX_DIR;
// A fresh secret for the n8n stand-in on every run (the stack is started once, by the main process).
const N8N_SECRET = randomBytes(32).toString("hex");
const WEB_DIST = join(tmpdir(), "owentech-e2e-web");

export default defineConfig({
  testDir: ".",
  outputDir: join(root, "test-results", "e2e"),
  // Journeys share one company and run in order.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { outputFolder: join(root, "playwright-report"), open: "never" }]],
  use: {
    baseURL: "http://localhost:5174",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/, teardown: "teardown" },
    { name: "teardown", testMatch: /global\.teardown\.ts/ },
    {
      name: "journeys",
      testMatch: /.*\.spec\.ts/,
      dependencies: ["setup"],
      // E2E_BROWSER_CHANNEL=chrome (or msedge) uses the installed, signed browser instead of Playwright's own
      // download, for machines where Windows app control blocks the downloaded one.
      use: { ...devices["Desktop Chrome"], channel: process.env.E2E_BROWSER_CHANNEL || undefined },
    },
  ],
  webServer: [
    {
      command: "npx tsx --env-file-if-exists=../../.env scripts/e2e-stack.ts",
      cwd: join(root, "apps", "api"),
      url: "http://localhost:3100/api/v1/health/live",
      env: {
        E2E_API_PORT: "3100",
        E2E_APP_URL: "http://localhost:5174",
        E2E_OUTBOX_DIR: OUTBOX_DIR,
        E2E_N8N_PORT: "5679",
        E2E_N8N_SECRET: N8N_SECRET,
      },
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // The BUILT app (what ships), served with its production security headers (CSP) by `vite preview`.
      // Built into a temp folder so apps/web/dist is never overwritten with a test build.
      command: `npx vite build --outDir "${WEB_DIST}" --emptyOutDir && npx vite preview --outDir "${WEB_DIST}" --port 5174 --strictPort`,
      cwd: join(root, "apps", "web"),
      url: "http://localhost:5174",
      env: { VITE_API_URL: "http://localhost:3100" },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
