// Dev and staging only: create the first user and company in the DEV or STAGING Supabase project, so someone can sign in.
//
//   npm run dev:bootstrap -- --email you@example.com --company "Acacia Test Co" [--platform-admin]
//
// Why this exists: sign-in never creates accounts (people join through invitations) and inviting needs an
// existing member, so a fresh project has no way in. This script:
//   1. creates the Supabase Auth user (email already confirmed, no email sent) or reuses an existing one;
//   2. creates the company (if its slug is new) and makes the user an active company_admin;
//   3. with --platform-admin, adds the user to public.platform_admins too;
//   4. writes audit rows, all in one transaction.
// Safe to re-run: existing user, company and membership are reused, never deleted or overwritten.
// Safety: refuses NODE_ENV=production, any prod-style flag, and any project that isn't dev or staging
// (scripts/lib/project-fence.mjs); on staging only "(synthetic)" companies. Never prints keys or connection strings.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { assertAllowedTarget } from "./lib/project-fence.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function out(line) {
  process.stdout.write(line + "\n");
}
function fail(message) {
  console.error(`dev:bootstrap: ${message}`);
  process.exit(1);
}

if ((process.env.NODE_ENV ?? "").toLowerCase() === "production") {
  fail("refusing to run with NODE_ENV=production. This script is for the dev project only.");
}
if (process.argv.slice(2).some((a) => /prod/i.test(a))) {
  fail("refusing a production-style flag. This script is for the dev project only.");
}

let args;
try {
  ({ values: args } = parseArgs({
    options: {
      email: { type: "string" },
      company: { type: "string" },
      "platform-admin": { type: "boolean", default: false },
    },
    strict: true,
  }));
} catch (err) {
  fail(
    `${err.message}\nUsage: npm run dev:bootstrap -- --email you@example.com --company "Acacia Test Co" [--platform-admin]`,
  );
}

const email = (args.email ?? "").trim().toLowerCase();
const companyName = (args.company ?? "").trim();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
  fail("--email must be a valid email address.");
if (companyName.length < 2 || companyName.length > 120) fail("--company must be 2–120 characters.");
const slug = companyName
  .toLowerCase()
  .normalize("NFKD")
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "");
if (!slug) fail("--company needs at least one letter or digit.");

// M10 fence: only the dev or staging project (never localhost: it needs Supabase Auth).
let target;
try {
  target = assertAllowedTarget(process.env, { script: "dev:bootstrap" });
} catch (err) {
  fail(err.message.replace(/^dev:bootstrap: /, ""));
}
if (target === "local") fail("needs a Supabase project (Auth), not a localhost database.");
// Staging holds synthetic data only (M10 plan): the company name must say so.
if (target === "staging" && !/\(synthetic\)$/i.test(companyName)) {
  fail('on staging the company name must end in "(synthetic)", e.g. --company "Staging Protea (synthetic)".');
}
out(`Target: ${target}`);

const DB_URL = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!DB_URL) fail("MIGRATION_DATABASE_URL (or DATABASE_URL) is not set in your local .env file.");
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  fail("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in your local .env file.");
}

// Dependencies of the API workspace; resolve them from there.
const requireFromApi = createRequire(join(root, "apps", "api", "package.json"));
const { default: postgres } = await import(pathToFileURL(requireFromApi.resolve("postgres")).href);
const { createClient } = await import(pathToFileURL(requireFromApi.resolve("@supabase/supabase-js")).href);

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const sql = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {}, connect_timeout: 15 });

try {
  // 1. Auth user: reuse if it exists (looked up in auth.users), else create with the email confirmed.
  const [existing] = await sql`select id from auth.users where lower(email) = ${email} limit 1`;
  let userId = existing?.id;
  if (userId) {
    out("  reused   auth user");
  } else {
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error || !data?.user)
      fail(`could not create the auth user (${error?.code ?? error?.status ?? "unknown error"}).`);
    userId = data.user.id;
    out("  created  auth user (email confirmed, no email sent)");
  }

  // 2–4. Profile, company, membership, optional platform admin and audit rows in one transaction.
  const result = await sql.begin(async (tx) => {
    await tx`insert into public.user_profiles (id, email) values (${userId}, ${email})
             on conflict (id) do nothing`;

    let [company] = await tx`select id, status from public.companies where slug = ${slug}`;
    let companyCreated = false;
    if (!company) {
      [company] =
        await tx`insert into public.companies (name, slug, status) values (${companyName}, ${slug}, 'trial')
                           returning id, status`;
      companyCreated = true;
      await tx`insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json)
               values (${company.id}, ${userId}, 'company.created', 'company', ${company.id},
                       ${tx.json({ slug, source: "dev_bootstrap" })})`;
    }

    const [membership] = await tx`
      insert into public.company_memberships (company_id, user_id, role, status)
      values (${company.id}, ${userId}, 'company_admin', 'active')
      on conflict (company_id, user_id) do nothing
      returning id`;
    if (membership) {
      await tx`insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json)
               values (${company.id}, ${userId}, 'membership.created', 'membership', ${membership.id},
                       ${tx.json({ role: "company_admin", source: "dev_bootstrap" })})`;
    }

    let platformAdded = false;
    if (args["platform-admin"]) {
      const rows = await tx`insert into public.platform_admins (user_id) values (${userId})
                            on conflict (user_id) do nothing returning user_id`;
      platformAdded = rows.length > 0;
      if (platformAdded) {
        await tx`insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json)
                 values (null, ${userId}, 'platform_admin.granted', 'user', ${userId},
                         ${tx.json({ source: "dev_bootstrap" })})`;
      }
    }
    return { companyCreated, companyStatus: company.status, membershipCreated: !!membership, platformAdded };
  });

  out(`  ${result.companyCreated ? "created" : "reused "}  company "${companyName}" (slug ${slug})`);
  out(
    result.membershipCreated
      ? "  created  company_admin membership"
      : "  reused   existing membership (role and status left as they were)",
  );
  if (args["platform-admin"]) out(`  ${result.platformAdded ? "added   " : "reused  "} platform admin`);
  if (result.companyStatus === "suspended")
    out("  note: this company is suspended, so its members are blocked.");
  out("\nDone. Start the app (npm run dev), open http://localhost:5173/sign-in and request a sign-in link.");
} catch (err) {
  const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
  fail(`failed (${code}). Nothing was half-written: the database steps run in one transaction.`);
} finally {
  await sql.end({ timeout: 5 });
}
