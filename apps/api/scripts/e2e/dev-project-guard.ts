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
