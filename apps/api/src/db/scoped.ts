import { sql } from "drizzle-orm";
import type { Database, Executor } from "./client";
import type { TenantContext, UserContext } from "../tenancy/types";

/**
 * Runs `fn` in a transaction as the RLS-bound `app_api` role with the tenant context set
 * transaction-locally. RLS policies read app.company_id / app.user_id; they reset at commit/rollback,
 * so a pooled connection never carries one request's tenant into the next.
 */
export function withTenant<T>(database: Database, ctx: TenantContext, fn: (tx: Executor) => Promise<T>) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role app_api`);
    await tx.execute(
      sql`select set_config('app.company_id', ${ctx.companyId}, true), set_config('app.user_id', ${ctx.userId}, true)`,
    );
    return fn(tx);
  });
}

/**
 * Identity-level transaction (no company selected): app.company_id is empty, so every tenant-table policy
 * matches nothing. Only the caller's own profile and the audited SECURITY DEFINER functions are usable.
 */
export function withUser<T>(database: Database, user: UserContext, fn: (tx: Executor) => Promise<T>) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role app_api`);
    await tx.execute(
      sql`select set_config('app.company_id', '', true), set_config('app.user_id', ${user.userId}, true)`,
    );
    return fn(tx);
  });
}

/**
 * Background-worker transaction (M3, migration 0011): runs as the RLS-bound `app_worker` role. With a
 * company id, RLS limits every query to that company exactly as for the API; with null, no tenant row is
 * visible and only app.claim_next_job() is useful. app.user_id is always empty: worker actions are system
 * actions (audit rows have no actor).
 */
export function withWorker<T>(
  database: Database,
  companyId: string | null,
  fn: (tx: Executor) => Promise<T>,
) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role app_worker`);
    await tx.execute(
      sql`select set_config('app.company_id', ${companyId ?? ""}, true), set_config('app.user_id', '', true)`,
    );
    return fn(tx);
  });
}

/**
 * Anonymous transaction for public, non-tenant data (the price list): `app_api` with no company and no user,
 * so every tenant-table policy matches nothing and only tables with an explicit public policy are readable.
 */
export function withPublic<T>(database: Database, fn: (tx: Executor) => Promise<T>) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role app_api`);
    await tx.execute(sql`select set_config('app.company_id', '', true), set_config('app.user_id', '', true)`);
    return fn(tx);
  });
}
