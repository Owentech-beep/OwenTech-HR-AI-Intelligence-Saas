/**
 * E2E fence, fail-closed (security review M2, 2026-12-15). The E2E stack and fixture use the service key and an
 * owner database connection: they create a synthetic company, grant a test account platform-admin, delete run
 * data and deliver every due outbox alert to a local stand-in. That must only ever happen on the DEV project.
 *
 * So the run refuses unless E2E_SUPABASE_PROJECT_REF names the dev project AND every Supabase URL and database
 * URL in use points at that same project. Checking NODE_ENV alone failed open: a local .env holding staging or
 * production keys with NODE_ENV=development would have been accepted.
 *
 * Error messages name the variable that doesn't match, never its value.
 */

import { readFileSync } from "node:fs";

const PROJECT_REF = /^[a-z0-9]{20}$/;

type Env = Record<string, string | undefined>;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** A Supabase database URL belongs to `ref`: direct host db.<ref>.supabase.co, or a pooler user "<role>.<ref>". */
function databaseIsProject(url: string, ref: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const user = decodeURIComponent(parsed.username).toLowerCase();
  return host === `db.${ref}.supabase.co` || user.endsWith(`.${ref}`);
}

/** Throws unless every configured Supabase/database URL belongs to the dev project named in E2E_SUPABASE_PROJECT_REF. */
export function assertDevProject(env: Env = process.env): void {
  const nodeEnv = (env.NODE_ENV ?? "").toLowerCase();
  if (nodeEnv === "production" || nodeEnv === "staging") {
    throw new Error("E2E: refusing to run with NODE_ENV=staging/production. It uses the dev project only.");
  }
  const ref = (env.E2E_SUPABASE_PROJECT_REF ?? "").trim().toLowerCase();
  if (!PROJECT_REF.test(ref)) {
    throw new Error(
      "E2E: set E2E_SUPABASE_PROJECT_REF in your local .env to the DEV project's ref (the 20 letters and digits " +
        "before .supabase.co in SUPABASE_URL). E2E refuses to run without it, so it can never touch staging or " +
        "production.",
    );
  }
  const problems: string[] = [];
  for (const name of ["SUPABASE_URL", "VITE_SUPABASE_URL"]) {
    const value = env[name];
    if (value && hostOf(value) !== `${ref}.supabase.co`) problems.push(name);
  }
  if (!env.SUPABASE_URL) problems.push("SUPABASE_URL (missing)");
  for (const name of ["DATABASE_URL", "MIGRATION_DATABASE_URL"]) {
    const value = env[name];
    if (value && !databaseIsProject(value, ref)) problems.push(name);
  }
  if (!env.DATABASE_URL && !env.MIGRATION_DATABASE_URL) problems.push("DATABASE_URL (missing)");
  if (problems.length) {
    throw new Error(
      `E2E: refusing to run. These settings don't point at the dev project named in E2E_SUPABASE_PROJECT_REF: ` +
        `${problems.join(", ")}.`,
    );
  }
}

/** The staging project's ref from deploy/staging.json (public), or null if it can't be read. */
export function stagingRefFromConfig(): string | null {
  try {
    const path = new URL("../../../../deploy/staging.json", import.meta.url);
    const { supabaseUrl } = JSON.parse(readFileSync(path, "utf8")) as { supabaseUrl?: string };
    const host = supabaseUrl ? hostOf(supabaseUrl) : null;
    const m = host ? /^([a-z0-9]{20})\.supabase\.co$/.exec(host) : null;
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/**
 * M10 staging journeys (tests/e2e-staging), fail-closed like the dev fence. They use staging's owner database
 * login and service key, so they run only:
 * - with E2E_TARGET=staging, inside GitHub Actions (the "E2E journeys (staging)" workflow, whose secrets the
 *   `staging` environment releases to `main` only); never from a computer;
 * - when every Supabase and database URL points at the staging project in deploy/staging.json, and the dev
 *   project isn't named as well.
 */
export function assertStagingProject(env: Env = process.env, stagingRef = stagingRefFromConfig()): void {
  if ((env.E2E_TARGET ?? "") !== "staging") throw new Error("E2E: staging journeys need E2E_TARGET=staging.");
  if (env.GITHUB_ACTIONS !== "true") {
    throw new Error(
      "E2E: staging journeys run only in GitHub Actions (Actions → E2E journeys (staging)), never from a computer.",
    );
  }
  if ((env.NODE_ENV ?? "").toLowerCase() === "production") {
    throw new Error("E2E: refusing to run with NODE_ENV=production.");
  }
  if (env.E2E_SUPABASE_PROJECT_REF) {
    throw new Error("E2E: E2E_SUPABASE_PROJECT_REF (the dev project) must not be set for a staging run.");
  }
  if (!stagingRef || !PROJECT_REF.test(stagingRef)) {
    throw new Error("E2E: deploy/staging.json has no staging project.");
  }
  const problems: string[] = [];
  for (const name of ["SUPABASE_URL", "VITE_SUPABASE_URL"]) {
    const value = env[name];
    if (value && hostOf(value) !== `${stagingRef}.supabase.co`) problems.push(name);
  }
  if (!env.SUPABASE_URL) problems.push("SUPABASE_URL (missing)");
  for (const name of ["DATABASE_URL", "MIGRATION_DATABASE_URL"]) {
    const value = env[name];
    if (value && !databaseIsProject(value, stagingRef)) problems.push(name);
  }
  if (!env.DATABASE_URL && !env.MIGRATION_DATABASE_URL) problems.push("DATABASE_URL (missing)");
  if (problems.length) {
    throw new Error(
      `E2E: refusing to run. These settings don't point at the staging project in deploy/staging.json: ` +
        `${problems.join(", ")}.`,
    );
  }
}

/** The fence for whichever target this run is for: staging (E2E_TARGET=staging) or, by default, dev. */
export function assertE2ETarget(env: Env = process.env): "dev" | "staging" {
  if (env.E2E_TARGET === "staging") {
    assertStagingProject(env);
    return "staging";
  }
  if (env.E2E_TARGET) throw new Error("E2E: E2E_TARGET must be empty (dev) or staging.");
  assertDevProject(env);
  return "dev";
}
