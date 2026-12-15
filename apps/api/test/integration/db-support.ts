import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { LOGIN_ROLE_QUERY, toLoginRoleInfo, type Database } from "../../src/db/client";

/**
 * Integration-test database access (dev project only, synthetic data).
 *
 * Everything a test file does happens inside ONE transaction on a reserved connection, which is
 * ROLLED BACK in teardown: no rows are left behind. API "transactions" become savepoints, and after each
 * one the role/tenant settings are reset, exactly as a COMMIT would in production.
 */
// Seeding needs the table owner, so prefer the migration (owner) connection once the API's own
// DATABASE_URL points at the restricted app_api_login role (security review M2, migration 0007).
export const DATABASE_URL = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || null;

export function skipReason(): string | null {
  if (!DATABASE_URL) {
    // In CI the database job must really run these tests: a missing URL is a broken job, not a skip.
    if (process.env.CI)
      throw new Error("CI: MIGRATION_DATABASE_URL is not set, so the database tests can't run.");
    return "MIGRATION_DATABASE_URL / DATABASE_URL is not set: skipping database integration tests. Add it to your local .env to run them.";
  }
  return null;
}

export type Conn = postgres.ReservedSql<Record<string, never>>;

export async function openRollbackDatabase() {
  if (!DATABASE_URL) throw new Error("MIGRATION_DATABASE_URL / DATABASE_URL is not set");
  const sql = postgres(DATABASE_URL, { max: 1, prepare: false, onnotice: () => {}, connect_timeout: 15 });
  let conn: Conn;
  try {
    conn = (await sql.reserve()) as Conn;
  } catch (err) {
    await sql.end({ timeout: 1 }).catch(() => {});
    // Never print the URL/host: code only. The original error is deliberately NOT attached as the
    // error cause because its message contains the database host name.
    // eslint-disable-next-line preserve-caught-error -- see above
    throw new Error(`cannot reach the dev database (${(err as { code?: string }).code ?? "unknown"})`);
  }
  await conn`begin`;
  // Drizzle registers its type parsers on `client.options`, which postgres.js only exposes on the pool,
  // not on a reserved connection. Both share the same options object internally, so pass the pool's.
  const db = drizzle(Object.assign(conn, { options: sql.options }));
  let n = 0;

  const resetContext = async () => {
    await conn`reset role`;
    await conn`select set_config('app.company_id', '', true), set_config('app.user_id', '', true)`;
  };

  const database: Database = {
    async transaction(fn) {
      const name = `it_sp_${++n}`;
      await conn.unsafe(`savepoint ${name}`);
      try {
        const result = await fn(db);
        await conn.unsafe(`release savepoint ${name}`);
        await resetContext();
        return result;
      } catch (err) {
        await conn.unsafe(`rollback to savepoint ${name}`);
        await conn.unsafe(`release savepoint ${name}`);
        await resetContext();
        throw err;
      }
    },
    ping: async () => true,
    inspectLoginRole: async () => toLoginRoleInfo(await db.execute(LOGIN_ROLE_QUERY)),
    close: async () => {},
  };

  return {
    conn,
    database,
    /** Runs `fn` in a savepoint that is always rolled back (for statements expected to fail). */
    async attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; code: string }> {
      const name = `it_try_${++n}`;
      await conn.unsafe(`savepoint ${name}`);
      try {
        const value = await fn();
        await conn.unsafe(`rollback to savepoint ${name}`);
        return { ok: true, value };
      } catch (err) {
        await conn.unsafe(`rollback to savepoint ${name}`);
        return { ok: false, code: String((err as { code?: string }).code ?? "unknown") };
      }
    },
    /** Become the API role with a tenant context (transaction-local). */
    async asApi(companyId: string | null, userId: string | null) {
      await conn`set local role app_api`;
      await conn`select set_config('app.company_id', ${companyId ?? ""}, true), set_config('app.user_id', ${userId ?? ""}, true)`;
    },
    resetContext,
    async rollback() {
      try {
        await conn`rollback`;
      } finally {
        conn.release();
        await sql.end({ timeout: 5 });
      }
    },
  };
}

export type RollbackDb = Awaited<ReturnType<typeof openRollbackDatabase>>;

const tag = () => randomUUID().slice(0, 8);

/** Seeds synthetic users and two companies (A, B) as the database owner, inside the open transaction. */
export async function seedTwoCompanies(conn: Conn) {
  const t = tag();
  const mkUser = async (label: string, { confirmed = true } = {}) => {
    const id = randomUUID();
    const email = `${label}-${t}@it.owentech.invalid`;
    // Supabase sets email_confirmed_at once the user proves they own the address (magic link / invite).
    await conn`insert into auth.users (id, email, aud, role, email_confirmed_at)
      values (${id}, ${email}, 'authenticated', 'authenticated', ${confirmed ? new Date().toISOString() : null})`;
    await conn`insert into public.user_profiles (id, email, full_name) values (${id}, ${email}, ${`IT ${label}`})`;
    return { id, email };
  };
  const mkCompany = async (name: string) => {
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${t}`;
    const [row] = await conn<{ id: string }[]>`
      insert into public.companies (name, slug, status) values (${name}, ${slug}, 'active') returning id`;
    return { id: row!.id, name, slug };
  };
  const mkMember = async (companyId: string, userId: string, role: string) => {
    const [row] = await conn<{ id: string }[]>`
      insert into public.company_memberships (company_id, user_id, role) values (${companyId}, ${userId}, ${role}) returning id`;
    return row!.id;
  };
  const mkInvite = async (companyId: string, email: string, role: string) => {
    const [row] = await conn<{ id: string }[]>`
      insert into public.company_invitations (company_id, email, role, expires_at)
      values (${companyId}, ${email}, ${role}, now() + interval '7 days') returning id`;
    return row!.id;
  };

  const coA = await mkCompany(`IT Alpha ${t}`);
  const coB = await mkCompany(`IT Bravo ${t}`);
  const aAdmin = await mkUser("a-admin");
  const aEmployee = await mkUser("a-emp");
  const bAdmin = await mkUser("b-admin");
  const platformOwner = await mkUser("owner");
  const loner = await mkUser("loner");
  const unconfirmed = await mkUser("unconfirmed", { confirmed: false });
  const invitee = await mkUser("invitee");

  const aAdminMem = await mkMember(coA.id, aAdmin.id, "company_admin");
  const aEmpMem = await mkMember(coA.id, aEmployee.id, "employee");
  const bAdminMem = await mkMember(coB.id, bAdmin.id, "company_admin");
  const aInvite = await mkInvite(coA.id, `a-invitee-${t}@it.owentech.invalid`, "employee");
  const bInviteEmail = `b-invitee-${t}@it.owentech.invalid`;
  const bInvite = await mkInvite(coB.id, bInviteEmail, "employee");

  await conn`insert into public.audit_events (company_id, actor_user_id, action) values
    (${coA.id}, ${aAdmin.id}, 'company.updated'), (${coB.id}, ${bAdmin.id}, 'company.updated')`;
  // M7: each company already has its Essential trial subscription (migration 0016's companies trigger).
  await conn`insert into public.platform_admins (user_id) values (${platformOwner.id})`;

  return {
    coA,
    coB,
    users: { aAdmin, aEmployee, bAdmin, platformOwner, loner, unconfirmed, invitee },
    memberships: { aAdmin: aAdminMem, aEmployee: aEmpMem, bAdmin: bAdminMem },
    invitations: { a: aInvite, b: bInvite, bEmail: bInviteEmail },
  };
}

export type Seed = Awaited<ReturnType<typeof seedTwoCompanies>>;
