import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Unit + Supertest route tests, plus the API-layer tenant-isolation suite (in-memory store).
    // Database tests (*.int.test.ts) run only via `npm run test:integration` (vitest.integration.config.ts).
    dir: "../..",
    include: [
      "apps/api/src/**/*.test.ts",
      "apps/api/test/**/*.test.ts",
      "tests/tenant-isolation/**/*.test.ts",
      "tests/ai-evals/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/*.int.test.ts"],
  },
});
