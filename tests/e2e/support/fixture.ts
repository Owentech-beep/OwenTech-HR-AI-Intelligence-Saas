import postgres from "postgres";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { assertE2ETarget } from "../../../apps/api/scripts/e2e/dev-project-guard";

/**
 * E2E fixture on the DEV project only (M9 plan §5, Owen 2026-12-15).
 *
 * One permanent synthetic company, "E2E Protea (synthetic)", with permanent synthetic accounts (admin, HR
 * manager, OwenTech platform owner) at example.com, a reserved domain that never receives mail. Each run
 * invites a fresh employee. `resetRunData` removes everything the runs create: conversations, HR requests,
 * documents (rows and stored files), jobs, usage records, invitations and the invited employees' accounts.
 * Audit rows stay: they are append-only by design (that is their job), which is why the company is permanent.
 *
 * Every delete is fenced to the one company whose name starts with "E2E ", and nothing connects unless every
 * Supabase and database URL belongs to the dev project named in E2E_SUPABASE_PROJECT_REF, or, for the M10
 * staging journeys (tests/e2e-staging, E2E_TARGET=staging, GitHub Actions only), to the staging project in
 * deploy/staging.json. Sign-in uses one-time links made with the service key: no email is sent.
 * Never prints keys, tokens or connection strings.
 */

/** The web app under test: the local preview (dev) or the staging site (set by tests/e2e-staging). */
export const APP_URL = process.env.E2E_WEB_URL ?? "http://localhost:5174";
const STAGING = process.env.E2E_TARGET === "staging";
export const E2E_COMPANY = { name: "E2E Protea (synthetic)", slug: "e2e-protea-synthetic" };
export const PEOPLE = {
  admin: "e2e-admin@example.com",
  hr: "e2e-hr@example.com",
  owner: "e2e-owner@example.com",
} as const;
export const INVITED_EMPLOYEE_PREFIX = "e2e-employee-";
export const E2E_EMBEDDING_MODEL = "e2e-fake-embed";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`E2E: ${name} is not set in your local .env`);
  return v;
}

/** Fail closed: only the dev project named in E2E_SUPABASE_PROJECT_REF (security review M2), or staging (M10). */
export function assertDevOnly() {
  assertE2ETarget();
}

export function connect() {
  assertDevOnly();
  const sql = postgres(process.env.MIGRATION_DATABASE_URL || required("DATABASE_URL"), {
    max: 1,
    prepare: false,
    onnotice: () => {},
    connect_timeout: 15,
  });
  const admin: SupabaseClient = createClient(
    required("SUPABASE_URL"),
    required("SUPABASE_SERVICE_ROLE_KEY"),
    {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    },
  );
  return { sql, admin };
}

type Db = ReturnType<typeof connect>;

async function ensureAuthUser({ sql, admin }: Db, email: string): Promise<string> {
  const [existing] = await sql<
    { id: string }[]
  >`select id from auth.users where lower(email) = ${email} limit 1`;
  if (existing) return existing.id;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error || !data?.user)
    throw new Error(`E2E: could not create ${email} (${error?.code ?? error?.status})`);
  return data.user.id;
}

/** Creates (once) the company, accounts and the fake embedding model's zero price. Safe to re-run. */
export async function ensureFixture(db: Db) {
  const { sql } = db;
  // The stand-in embedder exists only in the dev E2E stack; staging embeds with the real Voyage model.
  if (!STAGING)
    await sql`insert into public.ai_model_prices
      (provider, model_id, input_usd_per_mtok, usd_zar_rate, source_note, effective_from)
    values ('voyage', ${E2E_EMBEDDING_MODEL}, 0, 18.5, 'E2E stand-in embedder (no real cost)', '2026-01-01')
    on conflict (provider, model_id, effective_from) do nothing`;

  const ids = {
    admin: await ensureAuthUser(db, PEOPLE.admin),
    hr: await ensureAuthUser(db, PEOPLE.hr),
    owner: await ensureAuthUser(db, PEOPLE.owner),
  };
  const companyId = await sql.begin(async (tx) => {
    for (const [key, id] of Object.entries(ids)) {
      const name = { admin: "Ayanda Admin (E2E)", hr: "Hlengiwe HR (E2E)", owner: "OwenTech Owner (E2E)" }[
        key
      ];
      await tx`insert into public.user_profiles (id, email, full_name)
        values (${id}, ${PEOPLE[key as keyof typeof PEOPLE]}, ${name!}) on conflict (id) do nothing`;
    }
    let [company] = await tx<{ id: string; name: string }[]>`
      select id, name from public.companies where slug = ${E2E_COMPANY.slug}`;
    if (!company) {
      [company] = await tx<{ id: string; name: string }[]>`
        insert into public.companies (name, slug, status) values (${E2E_COMPANY.name}, ${E2E_COMPANY.slug}, 'active')
        returning id, name`;
    }
    for (const [key, role] of [
      ["admin", "company_admin"],
      ["hr", "hr_manager"],
    ] as const) {
      await tx`insert into public.company_memberships (company_id, user_id, role, status)
        values (${company!.id}, ${ids[key]}, ${role}, 'active')
        on conflict (company_id, user_id) do update set role = excluded.role, status = 'active'`;
    }
    return company!.id;
  });
  return { companyId, ids };
}

async function fencedCompanyId({ sql }: Db): Promise<string | null> {
  const [c] = await sql<{ id: string; name: string }[]>`
    select id, name from public.companies where slug = ${E2E_COMPANY.slug}`;
  if (!c) return null;
  if (!c.name.startsWith("E2E ")) throw new Error("E2E: the fixture company's name must start with 'E2E '");
  return c.id;
}

/** Removes everything the E2E runs created in the E2E company (not its audit trail). */
export async function resetRunData(db: Db) {
  const { sql, admin } = db;
  const cid = await fencedCompanyId(db);
  if (!cid) return;

  // Stored files first (the rows hold their paths).
  const paths = await sql<{ p: string }[]>`
    select storage_object_path as p from public.knowledge_documents
    where company_id = ${cid} and storage_object_path is not null`;
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "hr-knowledge-private";
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage.from(bucket).remove(paths.slice(i, i + 100).map((r) => r.p));
    if (error) throw new Error(`E2E: could not remove stored test files (${error.name})`);
  }

  const invited = await sql<{ id: string }[]>`
    select u.id from auth.users u
    join public.company_memberships m on m.user_id = u.id and m.company_id = ${cid}
    where lower(u.email) like ${`${INVITED_EMPLOYEE_PREFIX}%@example.com`}`;

  await sql.begin(async (tx) => {
    await tx`delete from public.message_feedback where company_id = ${cid}`;
    await tx`delete from public.message_citations where company_id = ${cid}`;
    await tx`delete from public.hr_request_comments where company_id = ${cid}`;
    await tx`delete from public.hr_requests where company_id = ${cid}`;
    await tx`delete from public.messages where company_id = ${cid}`;
    await tx`delete from public.conversations where company_id = ${cid}`;
    await tx`delete from public.usage_events where company_id = ${cid}`;
    await tx`delete from public.usage_alerts where company_id = ${cid}`;
    await tx`delete from public.jobs where company_id = ${cid}`;
    await tx`delete from public.document_chunks where company_id = ${cid}`;
    await tx`delete from public.knowledge_documents where company_id = ${cid}`;
    await tx`delete from public.company_invitations where company_id = ${cid}`;
    await tx`delete from public.company_memberships
      where company_id = ${cid} and user_id = any(${invited.map((u) => u.id)}::uuid[])`;
  });
  // Deleting the auth user also removes the profile (on delete cascade).
  for (const u of invited) {
    const { error } = await admin.auth.admin.deleteUser(u.id);
    if (error)
      throw new Error(`E2E: could not delete an invited test account (${error.code ?? error.status})`);
  }
}

/** The OwenTech owner account is a platform admin only while E2E runs. */
export async function setPlatformAdmin({ sql }: Db, userId: string, on: boolean) {
  if (on) await sql`insert into public.platform_admins (user_id) values (${userId}) on conflict do nothing`;
  else await sql`delete from public.platform_admins where user_id = ${userId}`;
}

/** A one-time sign-in link for an existing account (no email sent), opening `next` afterwards. */
export async function signInUrl({ admin }: Db, email: string, next = "/"): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const hash = data?.properties?.hashed_token;
  if (error || !hash) throw new Error(`E2E: could not make a sign-in link (${error?.code ?? error?.status})`);
  return `${APP_URL}/auth/confirm?next=${encodeURIComponent(next)}&token_hash=${hash}&type=email`;
}

/** Fails fast when the normal dev stack is running: its worker would take the E2E jobs with real Voyage. */
export async function assertDevStackStopped() {
  const ok = await fetch("http://localhost:3000/api/v1/health/live", { signal: AbortSignal.timeout(1500) })
    .then((r) => r.ok)
    .catch(() => false);
  if (ok) {
    throw new Error(
      "E2E: your normal `npm run dev` is running (port 3000). Stop it first: its worker shares the job queue " +
        "and would process the test documents with real Voyage.",
    );
  }
}

/** An access token for API calls the web app has no screen for yet (inviting someone). No email is sent. */
export async function accessToken({ admin }: Db, email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const hash = data?.properties?.hashed_token;
  if (error || !hash) throw new Error(`E2E: could not make a sign-in link (${error?.code ?? error?.status})`);
  const anon = createClient(required("SUPABASE_URL"), required("VITE_SUPABASE_ANON_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const verified = await anon.auth.verifyOtp({ token_hash: hash, type: "email" });
  const token = verified.data.session?.access_token;
  if (verified.error || !token)
    throw new Error(`E2E: sign-in failed (${verified.error?.code ?? "no session"})`);
  return token;
}

/**
 * Staging only (M10): a pending invitation plus its one-time link, made directly instead of through the invite
 * endpoint. That endpoint sends a real email from the staging project, and mail to example.com bounces, which
 * would count against the project's email sending. Accepting it still goes through the app and the API.
 */
export async function stagingInvitationLink(
  { sql, admin }: Db,
  email: string,
  companyId: string,
  invitedBy: string,
): Promise<string> {
  const [inv] = await sql<{ id: string }[]>`
    insert into public.company_invitations (company_id, email, role, invited_by, expires_at)
    values (${companyId}, ${email.toLowerCase()}, 'employee', ${invitedBy}, now() + interval '1 day')
    returning id`;
  const { data, error } = await admin.auth.admin.generateLink({ type: "invite", email });
  const hash = data?.properties?.hashed_token;
  if (error || !hash)
    throw new Error(`E2E: could not make an invitation link (${error?.code ?? error?.status})`);
  const next = `/accept-invitation?invitationId=${inv!.id}`;
  return `${APP_URL}/auth/confirm?next=${encodeURIComponent(next)}&token_hash=${hash}&type=invite`;
}
