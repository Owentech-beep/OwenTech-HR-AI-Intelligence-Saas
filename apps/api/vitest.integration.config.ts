import { defineConfig } from "vitest/config";

// Database integration tests against the DEV Supabase project only (synthetic data, rolled back).
// DATABASE_URL comes from the git-ignored root env file via `node --env-file-if-exists` in the npm script.
if ((process.env.NODE_ENV ?? "").toLowerCase() === "production") {
  throw new Error("Refusing to run integration tests with NODE_ENV=production.");
}

export default defineConfig({
  test: {
    environment: "node",
    dir: "../..",
    include: ["apps/api/test/integration/**/*.int.test.ts", "tests/tenant-isolation/**/*.int.test.ts"],
    // One file at a time: each holds a single long transaction on the dev database.
    fileParallelism: false,
    // Generous: every request makes several round trips to the remote dev database (2-5 s each from SA).
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
