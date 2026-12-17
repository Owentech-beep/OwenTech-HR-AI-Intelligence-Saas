/**
 * Smoke tests against a deployed environment (M10). Read-only: no sign-in, nothing written.
 *
 *   npm run smoke -- staging                       check staging (URLs from deploy/staging.json)
 *   npm run smoke -- staging --expect-version abc1234  also require that commit to be live
 *
 * Staging's API on Render's free plan sleeps after 15 idle minutes; the first call wakes it (about a minute),
 * so this waits up to 2 minutes for /health/live before running the checks.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { placeholdersIn, stagingConfigSchema } from "./deploy/render-blueprint";
import { runSmoke } from "./deploy/smoke";

const root = join(import.meta.dirname, "..", "..", "..");

function fail(message: string): never {
  console.error(`smoke: ${message}`);
  process.exit(1);
}

let values: { "expect-version"?: string };
let positionals: string[];
try {
  ({ values, positionals } = parseArgs({
    options: { "expect-version": { type: "string" } },
    allowPositionals: true,
    strict: true,
  }));
} catch (err) {
  fail(`${(err as Error).message}\nUsage: npm run smoke -- staging [--expect-version <commit>]`);
}
if (positionals.length !== 1 || positionals[0] !== "staging") {
  fail("only `staging` is supported (there is no production target here).");
}
const expectVersion = values["expect-version"];
if (expectVersion !== undefined && !/^[0-9a-f]{7,40}$/i.test(expectVersion)) {
  fail("--expect-version must be a git commit hash (7 to 40 hex characters).");
}

const config = stagingConfigSchema.parse(
  JSON.parse(readFileSync(join(root, "deploy", "staging.json"), "utf8")),
);
const pending = placeholdersIn(config);
if (pending.length) fail(`deploy/staging.json still has placeholders: ${pending.join(", ")}.`);

// Wake the free API before the timed checks.
const deadline = Date.now() + 120_000;
for (;;) {
  try {
    const res = await fetch(`${new URL(config.apiUrl).origin}/api/v1/health/live`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) break;
  } catch {
    // still waking up
  }
  if (Date.now() > deadline) fail("the staging API didn't answer within 2 minutes.");
  process.stdout.write("Waiting for the staging API to wake up...\n");
  await new Promise((r) => setTimeout(r, 5_000));
}

const results = await runSmoke({ ...config, expectVersion });
for (const r of results) process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}\n`);
const failed = results.filter((r) => !r.ok).length;
process.stdout.write(`\n${results.length - failed}/${results.length} passed\n`);
process.exit(failed ? 1 : 0);
