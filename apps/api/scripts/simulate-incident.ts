/**
 * M8: proves the alert chain works, locally or in staging. NEVER production.
 *
 *   npm run simulate:incident -- --env local --scenario all
 *   npm run simulate:incident -- --env staging --scenario provider
 *
 * Scenarios (db, provider, n8n, email, all) each record one synthetic `alerts.simulation` incident with the
 * scenario as its code, through the real app.record_incident (as the API role). The worker's notifier then
 * delivers it. Run it twice to see deduplication: the count goes up, no second email.
 * To see retries and dead-letter, run `npm run n8n:mock -- --fail` (or point the webhook at a dead URL).
 *
 * With MIGRATION_DATABASE_URL set, it then watches for up to --wait seconds (default 60) and prints a table:
 * scenario | incident | alert status | attempts | allowlist check. That watch is read-only.
 * Resolve the test incidents afterwards on the Platform page (a note is required and audited).
 */
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { loadEnv } from "../src/config/env";
import { createDatabase } from "../src/db/client";
import { withPublic } from "../src/db/scoped";
import { buildWebhookPayload } from "../src/incidents/payload";

const out = (line: string) => process.stdout.write(`${line}\n`);

const SCENARIOS = ["db", "provider", "n8n", "email"] as const;
type Scenario = (typeof SCENARIOS)[number];

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const env = loadEnv();
const target = arg("env", "local");
const scenarioArg = arg("scenario", "all");
const waitSeconds = Math.min(Math.max(Number(arg("wait", "60")) || 60, 0), 600);

if (target === "production" || env.NODE_ENV === "production") {
  console.error("simulate:incident never runs against production.");
  process.exit(1);
}
if (target !== "local" && target !== "staging") {
  console.error("--env must be local or staging.");
  process.exit(1);
}
if (target === "local" && env.NODE_ENV === "staging") {
  console.error("This .env is for staging: pass --env staging to confirm.");
  process.exit(1);
}
const scenarios: Scenario[] =
  scenarioArg === "all" ? [...SCENARIOS] : SCENARIOS.filter((s) => s === scenarioArg);
if (scenarios.length === 0) {
  console.error(`--scenario must be one of: ${SCENARIOS.join(", ")}, all.`);
  process.exit(1);
}
if (!env.DATABASE_URL) {
  console.error("Needs DATABASE_URL in your .env.");
  process.exit(1);
}

const database = createDatabase(env.DATABASE_URL);
const runId = `sim-${Date.now().toString(36)}`;
const ids = new Map<Scenario, string>();
for (const scenario of scenarios) {
  const rows = (await withPublic(database, (tx) =>
    tx.execute(
      sql`select app.record_incident('alerts.simulation', ${`scenario_${scenario}`}, ${runId}, null) as id`,
    ),
  )) as unknown as { id: string }[];
  ids.set(scenario, rows[0]!.id);
  out(`recorded ${scenario}: incident ${rows[0]!.id.slice(0, 8)} (request ${runId})`);
}
await database.close();

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl || waitSeconds === 0) {
  out("\nWatch delivery on the Platform page (or set MIGRATION_DATABASE_URL to watch here).");
  process.exit(0);
}

// Read-only watch with the owner login (incident tables have no API grants).
const owner = postgres(ownerUrl, { max: 1, prepare: false, onnotice: () => {} });
type Row = {
  id: string;
  occurrence_count: number;
  status: string | null;
  attempts: number | null;
  payload: unknown;
};
const deadline = Date.now() + waitSeconds * 1000;
let rows: Row[];
for (;;) {
  rows = await owner<Row[]>`
    select i.id, i.occurrence_count, o.status, o.attempt_count as attempts, o.payload_json as payload
      from public.system_incidents i
      left join lateral (select * from public.notification_outbox o where o.incident_id = i.id
                          order by o.created_at desc limit 1) o on true
     where i.id = any(${[...ids.values()]}::uuid[])`;
  const settled = rows.every((r) => r.status === "sent" || r.status === "dead_letter" || r.status === null);
  if (settled || Date.now() > deadline) break;
  await new Promise((r) => setTimeout(r, 2000));
}
await owner.end({ timeout: 5 });

out("\nscenario | incident | occurrences | alert status | attempts | allowlist check");
for (const [scenario, id] of ids) {
  const r = rows.find((x) => x.id === id);
  const safe = r?.payload
    ? buildWebhookPayload(r.payload, {
        environment: env.NODE_ENV,
        appUrl: env.APP_URL,
        sentAt: new Date(),
      }) !== null
    : null;
  out(
    `${scenario} | ${id.slice(0, 8)} | ${r?.occurrence_count ?? "?"} | ${r?.status ?? "no new alert (duplicate)"} | ` +
      `${r?.attempts ?? "-"} | ${safe === null ? "-" : safe ? "pass" : "FAIL"}`,
  );
}
out(
  "\nemail received? Check the inbox n8n sends to (or the n8n:mock output). Then resolve on the Platform page.",
);
