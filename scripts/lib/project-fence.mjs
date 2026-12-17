// Project fence for the database scripts (M10 plan §7), fail-closed like the E2E fence (security review M2).
//
// db:migrate and dev:bootstrap use the owner database connection and the service key. They may only touch:
//   - "dev":     the Supabase project named in E2E_SUPABASE_PROJECT_REF (your local .env);
//   - "staging": the Supabase project in deploy/staging.json (supabaseUrl);
//   - "local":   a throwaway Postgres on localhost (CI's service container).
// Every Supabase and database URL in use must point at that same target. Anything else, production included,
// is refused. Checking NODE_ENV alone failed open: a .env holding production keys with NODE_ENV=development
// would have been accepted.
//
// Messages name the setting that doesn't match, never its value.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_REF = /^[a-z0-9]{20}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The Supabase project ref an API URL belongs to (https://<ref>.supabase.co), or null. */
export function refOfSupabaseUrl(url) {
  const host = parse(url)?.hostname.toLowerCase() ?? "";
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(host);
  return m ? m[1] : null;
}

/**
 * Where a database URL points: { local: true } for localhost, { ref } for a Supabase project (direct host
 * db.<ref>.supabase.co or a pooler user "<role>.<ref>"), or null if it can't tell.
 */
export function targetOfDatabaseUrl(url) {
  const parsed = parse(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(host)) return { local: true };
  const direct = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(host);
  if (direct) return { ref: direct[1] };
  const user = decodeURIComponent(parsed.username).toLowerCase();
  const pooled = /\.([a-z0-9]{20})$/.exec(user);
  if (pooled && host.endsWith(".supabase.com")) return { ref: pooled[1] };
  return null;
}

/** The staging project's ref from deploy/staging.json, or null while it still holds the placeholder. */
export function stagingRefFromConfig(configPath = join(root, "deploy", "staging.json")) {
  try {
    const { supabaseUrl } = JSON.parse(readFileSync(configPath, "utf8"));
    return typeof supabaseUrl === "string" ? refOfSupabaseUrl(supabaseUrl) : null;
  } catch {
    return null;
  }
}

/**
 * Throws unless every Supabase/database URL in `env` points at one allowed target. Returns "dev", "staging" or
 * "local" so the script can say where it is about to write.
 * @param {Record<string, string | undefined>} env
 * @param {{ script: string, stagingRef?: string | null }} options
 */
export function assertAllowedTarget(env, { script, stagingRef = stagingRefFromConfig() }) {
  const refuse = (msg) => {
    throw new Error(`${script}: refusing to run. ${msg}`);
  };
  const nodeEnv = (env.NODE_ENV ?? "").toLowerCase();
  if (nodeEnv === "production")
    refuse("NODE_ENV=production. Production needs Owen's approval and a release process.");

  const devRef = (env.E2E_SUPABASE_PROJECT_REF ?? "").trim().toLowerCase();
  const allowed = new Map();
  if (PROJECT_REF.test(devRef)) allowed.set(devRef, "dev");
  if (stagingRef && PROJECT_REF.test(stagingRef) && !allowed.has(stagingRef))
    allowed.set(stagingRef, "staging");

  const dbNames = ["MIGRATION_DATABASE_URL", "DATABASE_URL"].filter((n) => env[n]);
  if (dbNames.length === 0) refuse("MIGRATION_DATABASE_URL (or DATABASE_URL) is not set.");

  // Each URL's target: "local", a project ref, or unknown.
  const targets = [];
  const unknown = [];
  for (const name of dbNames) {
    const t = targetOfDatabaseUrl(env[name]);
    if (!t) unknown.push(name);
    else targets.push({ name, key: t.local ? "local" : t.ref });
  }
  for (const name of ["SUPABASE_URL", "VITE_SUPABASE_URL"].filter((n) => env[n])) {
    const ref = refOfSupabaseUrl(env[name]);
    if (!ref) unknown.push(name);
    else targets.push({ name, key: ref });
  }
  if (unknown.length)
    refuse(`These settings don't point at a Supabase project or localhost: ${unknown.join(", ")}.`);

  const keys = new Set(targets.map((t) => t.key));
  // A localhost database with a Supabase URL alongside is a mix-up, not CI.
  if (keys.size > 1) {
    refuse(`These settings point at different places: ${targets.map((t) => t.name).join(", ")}.`);
  }
  const [key] = keys;
  if (key === "local") return "local";
  const target = allowed.get(key);
  if (!target) {
    refuse(
      allowed.size === 0
        ? "Set E2E_SUPABASE_PROJECT_REF in your local .env to the DEV project's ref (the 20 letters and digits " +
            "before .supabase.co in SUPABASE_URL). The database scripts only run on the dev or staging project."
        : "These settings point at a project that is neither the dev project (E2E_SUPABASE_PROJECT_REF) nor " +
            `staging (deploy/staging.json): ${targets.map((t) => t.name).join(", ")}.`,
    );
  }
  return target;
}
