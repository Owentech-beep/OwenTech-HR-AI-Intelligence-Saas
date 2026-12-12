import postgres from "postgres";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import type { PgDatabase } from "drizzle-orm/pg-core";

/** Anything that can run queries: the pool, a transaction or a savepoint. */
export type Executor = PgDatabase<PostgresJsQueryResultHKT>;

/**
 * The only way the API reaches Postgres. Every user-driven query runs inside `transaction()` via
 * withTenant()/withUser() (src/db/scoped.ts), which switches to the RLS-bound `app_api` role first.
 */
export interface Database {
  transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  /** Attributes of the role the connection string logs in as (startup safety check). */
  inspectLoginRole(): Promise<LoginRoleInfo>;
  close(): Promise<void>;
}

export interface LoginRoleInfo {
  name: string;
  superuser: boolean;
  bypassRls: boolean;
  /** Can it `SET ROLE app_api`? Without that, no user query can run. */
  canBecomeApi: boolean;
}

/** Read-only query against pg_roles (readable by every role). */
export const LOGIN_ROLE_QUERY = sql`
  select r.rolname as name, r.rolsuper as superuser, r.rolbypassrls as bypass_rls,
         case when exists (select 1 from pg_roles where rolname = 'app_api')
              then pg_has_role(current_user, 'app_api', 'member') else false end as can_become_api
  from pg_roles r where r.rolname = current_user`;

export function toLoginRoleInfo(rows: unknown): LoginRoleInfo {
  const r = (rows as Record<string, unknown>[])[0];
  if (!r) throw new Error("login role not found in pg_roles");
  return {
    name: String(r.name),
    superuser: r.superuser === true,
    bypassRls: r.bypass_rls === true,
    canBecomeApi: r.can_become_api === true,
  };
}

export type LoginRoleVerdict = { level: "ok" } | { level: "warn" | "refuse"; reason: string };

/**
 * Security review M2. Staging/production must not run with a login role that bypasses RLS: the API must
 * connect as app_api_login (database/migrations/0007). Development only warns, so the old `postgres`
 * connection string keeps working until Owen switches it.
 */
export function loginRoleVerdict(info: LoginRoleInfo, nodeEnv: string): LoginRoleVerdict {
  const strict = nodeEnv === "production" || nodeEnv === "staging";
  if (!info.canBecomeApi) {
    return {
      level: "refuse",
      reason: "the database login role cannot SET ROLE app_api (run npm run db:migrate)",
    };
  }
  if (info.superuser || info.bypassRls) {
    const reason =
      "the database login role bypasses row level security; connect as app_api_login (see migration 0007)";
    return { level: strict ? "refuse" : "warn", reason };
  }
  return { level: "ok" };
}

export function createDatabase(url: string): Database {
  const client = postgres(url, {
    max: 10,
    prepare: false, // compatible with Supabase's transaction pooler
    onnotice: () => {},
    connect_timeout: 10,
    idle_timeout: 30,
  });
  const db = drizzle(client);
  return {
    transaction: (fn) => db.transaction((tx) => fn(tx)),
    ping: async () => {
      await db.execute(sql`select 1`);
      return true;
    },
    inspectLoginRole: async () => toLoginRoleInfo(await db.execute(LOGIN_ROLE_QUERY)),
    close: () => client.end({ timeout: 5 }),
  };
}
