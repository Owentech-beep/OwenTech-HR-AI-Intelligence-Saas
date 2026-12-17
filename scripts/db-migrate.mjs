// Applies database/migrations/*.sql then database/policies/*.sql in filename order (M2 plan §9 item 1).
//
//   npm run db:migrate            apply pending files
//   npm run db:migrate -- --status  list applied/pending without changing anything
//
// Each file runs in its own transaction and is recorded in public.schema_migrations with a SHA-256 checksum.
// If an already-applied file has changed, the run stops: write a new migration instead of editing old ones.
// Safety: refuses NODE_ENV=production, any prod-style flag, and any database that isn't dev, staging or localhost
// (scripts/lib/project-fence.mjs). Never prints connection strings or other env values.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertAllowedTarget } from "./lib/project-fence.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

/** CLI output (filenames and status only). */
function out(line) {
  process.stdout.write(line + "\n");
}

function fail(message) {
  console.error(`db:migrate: ${message}`);
  process.exit(1);
}

if ((process.env.NODE_ENV ?? "").toLowerCase() === "production") {
  fail(
    "refusing to run with NODE_ENV=production. Production migrations need Owen's approval and a release process.",
  );
}
if (args.some((a) => /prod/i.test(a))) {
  fail("refusing a production-style flag. This script is for the dev project only.");
}
const unknown = args.filter((a) => a !== "--status");
if (unknown.length) fail(`unknown argument(s): ${unknown.join(", ")}. Supported: --status`);
const statusOnly = args.includes("--status");

// Migrations run as the table owner. Once the API's DATABASE_URL uses the restricted app_api_login role
// (migration 0007), the owner (`postgres`) connection string lives in MIGRATION_DATABASE_URL.
// M10 fence: only the dev project, the staging project (deploy/staging.json) or a localhost database (CI).
let target;
try {
  target = assertAllowedTarget(process.env, { script: "db:migrate" });
} catch (err) {
  fail(err.message.replace(/^db:migrate: /, ""));
}
out(`Target: ${target}`);

const DB_URL = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!DB_URL) {
  fail(
    "MIGRATION_DATABASE_URL (or DATABASE_URL) is not set. Add the dev project's owner connection string to your local .env file.",
  );
}

// postgres.js is a dependency of the API workspace; resolve it from there.
const requireFromApi = createRequire(join(root, "apps", "api", "package.json"));
const { default: postgres } = await import(pathToFileURL(requireFromApi.resolve("postgres")).href);

function collect(dir) {
  const abs = join(root, "database", dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      // Normalise line endings so a Windows checkout does not change the checksum.
      const content = readFileSync(join(abs, f), "utf8").replace(/\r\n/g, "\n");
      return { name: `${dir}/${f}`, content, checksum: createHash("sha256").update(content).digest("hex") };
    });
}

const files = [...collect("migrations"), ...collect("policies")];

const sql = postgres(DB_URL, {
  max: 1,
  prepare: false, // works through Supabase's transaction pooler too
  onnotice: () => {},
  connect_timeout: 15,
});

function describeError(err) {
  // Postgres errors carry a SQLSTATE and a server message about the SQL; connection errors may carry host
  // names, so only their code is printed.
  if (err && typeof err === "object" && "severity" in err) {
    // 28xxx = authentication errors; their message names the login role, so print the code only.
    if (String(err.code ?? "").startsWith("28")) return `authentication error ${err.code}`;
    const pos = err.position ? ` (at character ${err.position})` : "";
    return `${err.code ?? "?"} ${err.message}${pos}`;
  }
  const code = err?.code ?? err?.name ?? "unknown";
  const hint =
    code === "ENOTFOUND" || code === "ENETUNREACH"
      ? " (host not reachable. Supabase direct-connection hosts are IPv6-only: if your network has no IPv6, use the" +
        " 'Session pooler' connection string from Supabase > Connect as DATABASE_URL)"
      : "";
  return `connection error ${code}${hint}`;
}

/** Errors whose messages this script wrote itself (safe to print). */
class MigrateError extends Error {}

let exitCode = 0;
try {
  await sql.unsafe(`
    create table if not exists public.schema_migrations (
      filename   text primary key,
      checksum   text not null,
      applied_at timestamptz not null default now()
    );
    alter table public.schema_migrations enable row level security;
    do $$
    declare r text;
    begin
      foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
          execute format('revoke all on table public.schema_migrations from %I', r);
        end if;
      end loop;
    end
    $$;
  `);

  await sql`select pg_advisory_lock(hashtext('owentech_schema_migrations'))`;

  const applied = new Map(
    (await sql`select filename, checksum from public.schema_migrations`).map((r) => [r.filename, r.checksum]),
  );

  const changed = files.filter((f) => applied.has(f.name) && applied.get(f.name) !== f.checksum);
  if (changed.length) {
    for (const f of changed) console.error(`  CHANGED  ${f.name}`);
    throw new MigrateError(
      "applied migration file(s) were modified. Restore them and add a new numbered file for the change.",
    );
  }

  let count = 0;
  for (const f of files) {
    if (applied.has(f.name)) {
      out(`  applied  ${f.name}`);
      continue;
    }
    if (statusOnly) {
      out(`  pending  ${f.name}`);
      continue;
    }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(f.content);
        await tx`insert into public.schema_migrations (filename, checksum) values (${f.name}, ${f.checksum})`;
      });
    } catch (err) {
      console.error(`  FAILED   ${f.name}: ${describeError(err)}`);
      throw new MigrateError("stopped at the first failed file; it was rolled back.", { cause: err });
    }
    out(`  APPLIED  ${f.name}`);
    count++;
  }
  out(statusOnly ? "db:migrate: status only, nothing changed." : `db:migrate: ${count} file(s) applied.`);
} catch (err) {
  console.error(`db:migrate: ${err instanceof MigrateError ? err.message : describeError(err)}`);
  exitCode = 1;
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
}
process.exit(exitCode);
