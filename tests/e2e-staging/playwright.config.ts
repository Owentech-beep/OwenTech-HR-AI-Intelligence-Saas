import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * M10 staging journeys: the M9 journeys, adapted, in a real browser against the DEPLOYED staging site and API
 * (real Supabase Auth and Storage, real Voyage embeddings, Render's security headers). Runs only in GitHub
 * Actions: Actions → "E2E journeys (staging)" (the fixture refuses anywhere else, see dev-project-guard.ts).
 *
 * The repository is public, so its Actions logs are too: no traces, screenshots or videos are kept, and
 * sign-in links never appear in error messages (support/session.ts).
 */
const root = resolve(import.meta.dirname, "../..");
const { webUrl } = JSON.parse(readFileSync(join(root, "deploy", "staging.json"), "utf8")) as {
  webUrl: string;
};
process.env.E2E_WEB_URL = webUrl;

export default defineConfig({
  testDir: ".",
  outputDir: join(root, "test-results", "e2e-staging"),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Real embeddings on a free Voyage key (about 3 requests a minute) and a free API that may be asleep.
  timeout: 360_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL: webUrl,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/, teardown: "teardown" },
    { name: "teardown", testMatch: /global\.teardown\.ts/ },
    {
      name: "journeys",
      testMatch: /.*\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
