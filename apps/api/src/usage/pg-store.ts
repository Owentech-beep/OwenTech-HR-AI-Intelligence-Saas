import { sql, type SQL } from "drizzle-orm";
import type { PlanFeature } from "@owentech/shared";
import type { Database, Executor } from "../db/client";
import { withTenant, withUser } from "../db/scoped";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import type { TenantContext, UserContext } from "../tenancy/types";
import { moneyString } from "./levels";
import { insertUsageEvent, selectActivePrices } from "./sql";
import type {
  DashboardRecord,
  JobHealthRecord,
  PlatformCompanyUsageRecord,
  PlatformUsageScope,
  UsageBlockRecord,
  UsageScope,
  UsageStateRecord,
  UsageStore,
} from "./types";

/**
 * Postgres store for plans, entitlements and usage (migration 0016, policy 0006). Everything goes through the
 * SECURITY DEFINER functions, which check membership, role or platform admin themselves; app_api has no direct
 * access to usage_blocks, usage_alerts or the usage_events it writes.
 */

/** 0016's SQLSTATEs → API errors; the rest as in M2. */
export function mapUsageDbError(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  switch (code) {
    case "OTSL1":
      return new AppError(
        "SEAT_LIMIT_REACHED",
        "Your plan's seats are all in use. Remove someone or ask OwenTech about a bigger plan.",
      );
    case "OTPL1":
      return new AppError("CONFLICT", "That plan isn't available.");
    case "OTST1":
      return new AppError("VALIDATION_FAILED", "Those subscription details aren't valid.");
    default:
      return mapDbError(err);
  }
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapUsageDbError(err);
  }
}

async function rows<T>(tx: Executor, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

const iso = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const num = (v: unknown): number => Number(v ?? 0);
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
/** Postgres numerics come back as strings; keep them as decimal strings. */
const dec = (v: unknown): string => (v === null || v === undefined ? "0" : String(v));

function features(v: unknown): Partial<Record<PlanFeature, boolean>> {
  const raw = (typeof v === "string" ? JSON.parse(v) : v) as Record<string, unknown> | null;
  const out: Partial<Record<PlanFeature, boolean>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, val] of Object.entries(raw)) if (typeof val === "boolean") out[k as PlanFeature] = val;
  return out;
}

const json = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

function usageScope(tx: Executor, ctx: TenantContext): UsageScope {
  return {
    ctx,

    async state(): Promise<UsageStateRecord> {
      const r = (
        await rows<Record<string, unknown>>(
          tx,
          sql`select subscription_status, plan_code, plan_name, plan_version, plan_status, features,
                     seat_cap, seats_used, pending_invites, unit_allowance, block_units,
                     units_used::text as units_used,
                     to_jsonb(period_start) #>> '{}' as period_start,
                     to_jsonb(period_end) #>> '{}' as period_end
                from app.company_usage_state()`,
        )
      )[0];
      if (!r) throw new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
      return {
        subscriptionStatus: (r.subscription_status as UsageStateRecord["subscriptionStatus"]) ?? null,
        planCode: (r.plan_code as string | null) ?? null,
        planName: (r.plan_name as string | null) ?? null,
        planVersion: intOrNull(r.plan_version),
        planStatus: (r.plan_status as UsageStateRecord["planStatus"]) ?? null,
        features: features(r.features),
        seatCap: intOrNull(r.seat_cap),
        seatsUsed: num(r.seats_used),
        pendingInvites: num(r.pending_invites),
        unitAllowance: num(r.unit_allowance),
        blockUnits: num(r.block_units),
        unitsUsed: dec(r.units_used),
        periodStart: iso(r.period_start),
        periodEnd: iso(r.period_end),
      };
    },

    async recordCrossings(requestId) {
      const r = await rows<{ threshold: number }>(
        tx,
        sql`select threshold from app.usage_record_crossings(${requestId})`,
      );
      return r.map((x) => Number(x.threshold));
    },

    async dashboard(): Promise<DashboardRecord> {
      const r = (await rows<{ d: unknown }>(tx, sql`select app.company_dashboard() as d`))[0];
      const d = json<Record<string, unknown>>(r?.d);
      const answers = json<{ answered: number; abstained: number }>(d.answers);
      const feedback = json<{ helpful: number; notHelpful: number }>(d.feedback);
      return {
        activeUsers: num(d.activeUsers),
        documentsByStatus: json<Record<string, number>>(d.documentsByStatus),
        requestsByStatus: json<Record<string, number>>(d.requestsByStatus),
        requestsCreated: num(d.requestsCreated),
        medianFirstResponseHours:
          d.medianFirstResponseHours === null ? null : Number(d.medianFirstResponseHours),
        answers: { answered: num(answers.answered), abstained: num(answers.abstained) },
        abstentionReasons: json<DashboardRecord["abstentionReasons"]>(d.abstentionReasons),
        feedback: { helpful: num(feedback.helpful), notHelpful: num(feedback.notHelpful) },
        unitsByDay: json<{ day: string; units: number | string }[]>(d.unitsByDay).map((u) => ({
          day: u.day,
          units: String(u.units),
        })),
        recentChanges: json<{ action: string; targetType: string | null; at: string }[]>(d.recentChanges).map(
          (c) => ({ action: c.action, targetType: c.targetType ?? null, at: new Date(c.at).toISOString() }),
        ),
      };
    },

    listActivePrices(provider) {
      return selectActivePrices(tx, provider, new Date());
    },

    recordUsage(event) {
      return insertUsageEvent(tx, ctx.companyId, ctx.userId, event);
    },
  };
}

function toBlock(r: Record<string, unknown>): UsageBlockRecord {
  return {
    id: String(r.id),
    periodStart: iso(r.period_start),
    units: num(r.units),
    priceZar: moneyString(dec(r.price_zar)),
    status: r.status === "void" ? "void" : "active",
    note: (r.note as string | null) ?? null,
    createdAt: iso(r.created_at ?? new Date()),
  };
}

function platformScope(tx: Executor): PlatformUsageScope {
  return {
    async overview(requestId) {
      const r = await rows<Record<string, unknown>>(
        tx,
        sql`select company_id, name, slug, company_status, subscription_status, plan_code, plan_name, plan_version,
                   monthly_fee_zar::text as monthly_fee_zar, seat_cap, seats_used, pending_invites, unit_allowance,
                   block_units, units_used::text as units_used, cost_zar::text as cost_zar, has_overrides,
                   to_jsonb(period_start) #>> '{}' as period_start
              from app.platform_usage_overview(${requestId})`,
      );
      return r.map((x): PlatformCompanyUsageRecord => ({
        companyId: String(x.company_id),
        name: String(x.name),
        slug: String(x.slug),
        companyStatus: x.company_status as PlatformCompanyUsageRecord["companyStatus"],
        subscriptionStatus:
          (x.subscription_status as PlatformCompanyUsageRecord["subscriptionStatus"]) ?? null,
        planCode: (x.plan_code as string | null) ?? null,
        planName: (x.plan_name as string | null) ?? null,
        planVersion: intOrNull(x.plan_version),
        monthlyFeeZar: (x.monthly_fee_zar as string | null) ?? null,
        seatCap: intOrNull(x.seat_cap),
        seatsUsed: num(x.seats_used),
        pendingInvites: num(x.pending_invites),
        unitAllowance: num(x.unit_allowance),
        blockUnits: num(x.block_units),
        unitsUsed: dec(x.units_used),
        costZar: dec(x.cost_zar),
        hasOverrides: x.has_overrides === true,
        periodStart: iso(x.period_start),
      }));
    },

    async setSubscription(i) {
      await tx.execute(
        sql`select app.platform_set_subscription(${i.companyId}::uuid, ${i.planCode}, ${i.planVersion}::int,
              ${i.status}, ${i.seatOverride}::int, ${i.unitOverride}::int, ${i.requestId})`,
      );
    },

    async addBlock(i) {
      const r = (
        await rows<Record<string, unknown>>(
          tx,
          sql`select id, units, price_zar::text as price_zar, to_jsonb(period_start) #>> '{}' as period_start
                from app.platform_add_usage_block(${i.companyId}::uuid, ${i.blocks}::int, ${i.note}, ${i.requestId})`,
        )
      )[0];
      if (!r) throw new Error("platform_add_usage_block returned no row");
      return toBlock({ ...r, status: "active", note: i.note });
    },

    async listBlocks(companyId) {
      const r = await rows<Record<string, unknown>>(
        tx,
        sql`select id, to_jsonb(period_start) #>> '{}' as period_start, units, price_zar::text as price_zar,
                   status, note, to_jsonb(created_at) #>> '{}' as created_at
              from app.platform_list_usage_blocks(${companyId}::uuid)`,
      );
      return r.map(toBlock);
    },

    async voidBlock(companyId, blockId, requestId) {
      await tx.execute(
        sql`select app.platform_void_usage_block(${companyId}::uuid, ${blockId}::uuid, ${requestId})`,
      );
    },

    async health(): Promise<JobHealthRecord> {
      const r = (await rows<{ h: unknown }>(tx, sql`select app.platform_health() as h`))[0];
      const h = json<Record<string, unknown>>(r?.h);
      const a = (h.alerts ?? {}) as Record<string, unknown>;
      return {
        queued: num(h.queued),
        running: num(h.running),
        failedLast24h: num(h.failedLast24h),
        deadLast24h: num(h.deadLast24h),
        oldestQueuedSeconds: intOrNull(h.oldestQueuedSeconds),
        lastFinishedAt: h.lastFinishedAt ? new Date(String(h.lastFinishedAt)) : null,
        alerts: {
          pending: num(a.pending),
          retrying: num(a.retrying),
          deadLetter: num(a.deadLetter),
          oldestPendingSeconds: intOrNull(a.oldestPendingSeconds),
          openIncidents: num(a.openIncidents),
          lastSentAt: a.lastSentAt ? new Date(String(a.lastSentAt)) : null,
        },
      };
    },
  };
}

export class PgUsageStore implements UsageStore {
  constructor(private readonly database: Database) {}

  asTenant<T>(ctx: TenantContext, fn: (scope: UsageScope) => Promise<T>): Promise<T> {
    return guard(withTenant(this.database, ctx, (tx) => fn(usageScope(tx, ctx))));
  }

  asPlatform<T>(user: UserContext, fn: (scope: PlatformUsageScope) => Promise<T>): Promise<T> {
    return guard(withUser(this.database, user, (tx) => fn(platformScope(tx))));
  }
}
