/**
 * Latency baseline against a deployed environment (M10). Read-only: no sign-in, nothing written.
 *
 *   npm run latency -- staging                 30 timed calls per endpoint (after 3 warm-up calls)
 *   npm run latency -- staging --samples 60
 *
 * Calls run one after another from this machine, so the numbers include your own network to Render's region.
 * Staging's free API sleeps after 15 idle minutes; this wakes it first (up to 2 minutes) so the wake-up isn't timed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { latencyEndpoints, measure } from "./deploy/latency";
import { placeholdersIn, stagingConfigSchema } from "./deploy/render-blueprint";

const root = join(import.meta.dirname, "..", "..", "..");

function fail(message: string): never {
  console.error(`latency: ${message}`);
  process.exit(1);
}

let values: { samples?: string };
let positionals: string[];
try {
  ({ values, positionals } = parseArgs({
    options: { samples: { type: "string" } },
    allowPositionals: true,
    strict: true,
  }));
} catch (err) {
  fail(`${(err as Error).message}\nUsage: npm run latency -- staging [--samples 30]`);
}
if (positionals.length !== 1 || positionals[0] !== "staging") {
  fail("only `staging` is supported (there is no production target here).");
}
const samples = Number(values.samples ?? "30");
if (!Number.isInteger(samples) || samples < 5 || samples > 500)
  fail("--samples must be a whole number from 5 to 500.");

const config = stagingConfigSchema.parse(
  JSON.parse(readFileSync(join(root, "deploy", "staging.json"), "utf8")),
);
const pending = placeholdersIn(config);
if (pending.length) fail(`deploy/staging.json still has placeholders: ${pending.join(", ")}.`);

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

const out = (line: string) => process.stdout.write(`${line}\n`);
out(`Latency on staging, ${samples} calls per endpoint (ms, measured from this machine):\n`);
out("endpoint | p50 | p95 | max | failed");
let failed = false;
for (const endpoint of latencyEndpoints(config.apiUrl, config.webUrl)) {
  const r = await measure(endpoint, { samples, warmup: 3 });
  out(`${r.name} | ${r.p50} | ${r.p95} | ${r.max} | ${r.failures}`);
  if (r.failures > 0) failed = true;
}
if (failed) fail("some calls failed or answered with an unexpected status.");
