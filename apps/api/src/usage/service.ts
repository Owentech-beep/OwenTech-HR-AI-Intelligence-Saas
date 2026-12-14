import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import {
  COST_GUARDRAIL_PERCENT,
  PLAN_FEATURES,
  type AbstainReason,
  type AddUsageBlockRequest,
  type CompanyDashboardResponse,
  type CompanyUsageResponse,
  type EntitlementsResponse,
  type FeatureMap,
  type PlanFeature,
  type PlatformHealthResponse,
  type PlatformUsageResponse,
  type SetSubscriptionRequest,
  type UnitUsage,
  type UsageBlock,
} from "@owentech/shared";
import { costMicroUsd, toCost, toScaled } from "../ai/pricing";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import { requireTenant } from "../middleware/auth";
import type { TenantContext, UserContext } from "../tenancy/types";
import { moneyString, percentOf, unitsString, usageLevel } from "./levels";
import type { PlatformCompanyUsageRecord, UsageBlockRecord, UsageStateRecord, UsageStore } from "./types";

/**
 * Plans, entitlements and usage (M7 plan §5, cost-and-usage-control skill).
 *
 * Before a billable AI call: the plan must include the feature and the month's units must be below the
 * allowance plus paid blocks (otherwise 402, and nothing reaches Claude or Voyage). The call that crosses 100%
 * is allowed to finish; one answer at a time per conversation and the per-company rate limits bound the
 * overshoot. After usage is recorded, the 80%/100% warnings are checked (idempotent in the database, so a
 * missed check is caught by the next call).
 */

/** What the assistant and the knowledge search need from M7 (an interface, so tests can supply their own). */
export interface UsageGate {
  /** Throws FEATURE_NOT_IN_PLAN or AI_ALLOWANCE_EXHAUSTED before a billable call. */
  assertAiAvailable(ctx: TenantContext, feature: "assistant" | "knowledge"): Promise<void>;
  /** Meters the query embedding of an admin test search, then checks the warnings. Never throws. */
  recordSearch(
    ctx: TenantContext,
    usage: { model: string; totalTokens: number; latencyMs: number },
    requestId: string,
  ): Promise<void>;
  /** After metered usage is committed: records newly reached 80%/100% warnings. Never throws. */
  afterUsage(ctx: TenantContext, requestId: string): Promise<void>;
}

export interface UsageServiceDeps {
  store: UsageStore;
  logger: Logger;
  /** How long a company's feature switches are cached for the route middleware (default 30 s). */
  featureCacheMs?: number;
  /** M8: whether the n8n webhook settings are in place (shown on the Platform page). */
  alertsConfigured?: boolean;
  now?: () => Date;
}

export const allowanceExhausted = () =>
  new AppError(
    "AI_ALLOWANCE_EXHAUSTED",
    "This month's AI allowance is used up. Your HR team can still help: raise an HR request.",
  );

const notInPlan = () =>
  new AppError("FEATURE_NOT_IN_PLAN", "Your company's plan doesn't include this feature.");

export function toFeatureMap(f: Partial<Record<PlanFeature, boolean>>): FeatureMap {
  return Object.fromEntries(PLAN_FEATURES.map((k) => [k, f[k] === true])) as FeatureMap;
}

export function unitUsageOf(allowance: number, blockUnits: number, usedRaw: string): UnitUsage {
  const total = allowance + blockUnits;
  const used = unitsString(usedRaw);
  return {
    allowance,
    blockUnits,
    total,
    used,
    percent: percentOf(used, String(total)),
    level: usageLevel(used, total),
  };
}

function toUsageBlock(b: UsageBlockRecord): UsageBlock {
  return {
    id: b.id,
    periodStart: b.periodStart.toISOString(),
    units: b.units,
    priceZar: b.priceZar,
    status: b.status,
    note: b.note,
    createdAt: b.createdAt.toISOString(),
  };
}

/** Adds decimal strings exactly (scale 6), returning a scale-6 string. */
function addDecimals(values: string[]): string {
  let total = 0n;
  for (const v of values) {
    const m = /^(\d+)(?:\.(\d+))?$/.exec(v.trim());
    if (!m) continue;
    total += BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6) || "0");
  }
  const s = total.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`;
}

export function toPlatformCompany(r: PlatformCompanyUsageRecord): PlatformUsageResponse["companies"][number] {
  const costZar = moneyString(r.costZar);
  const hasFee = !!r.monthlyFeeZar && toScaled(moneyString(r.monthlyFeeZar), 2) > 0n;
  const costPercentOfFee = hasFee ? percentOf(r.costZar, r.monthlyFeeZar!) : null;
  // Exact comparison (cost × 100 > fee × guardrail), not the rounded percentage.
  const overGuardrail =
    hasFee &&
    toScaled(moneyString(r.costZar), 2) * 100n >
      toScaled(moneyString(r.monthlyFeeZar!), 2) * BigInt(COST_GUARDRAIL_PERCENT);
  return {
    companyId: r.companyId,
    name: r.name,
    slug: r.slug,
    companyStatus: r.companyStatus,
    plan:
      r.planCode && r.planName && r.planVersion && r.subscriptionStatus
        ? {
            code: r.planCode,
            name: r.planName,
            version: r.planVersion,
            subscriptionStatus: r.subscriptionStatus,
            monthlyFeeZar: moneyString(r.monthlyFeeZar ?? "0"),
          }
        : null,
    seats: { cap: r.seatCap, members: r.seatsUsed, pendingInvites: r.pendingInvites },
    units: unitUsageOf(r.unitAllowance, r.blockUnits, r.unitsUsed),
    costZar,
    costPercentOfFee,
    overGuardrail,
    hasOverrides: r.hasOverrides,
  };
}

export function createUsageService({
  store,
  logger,
  featureCacheMs = 30_000,
  alertsConfigured = false,
  now = () => new Date(),
}: UsageServiceDeps) {
  const featureCache = new Map<string, { at: number; features: FeatureMap }>();

  async function loadState(ctx: TenantContext): Promise<UsageStateRecord> {
    const state = await store.asTenant(ctx, (s) => s.state());
    featureCache.set(ctx.companyId, { at: now().getTime(), features: toFeatureMap(state.features) });
    return state;
  }

  async function featuresOf(ctx: TenantContext): Promise<FeatureMap> {
    const hit = featureCache.get(ctx.companyId);
    if (hit && now().getTime() - hit.at < featureCacheMs) return hit.features;
    return toFeatureMap((await loadState(ctx)).features);
  }

  const unitsOf = (s: UsageStateRecord) => unitUsageOf(s.unitAllowance, s.blockUnits, s.unitsUsed);

  async function afterUsage(ctx: TenantContext, requestId: string) {
    try {
      const reached = await store.asTenant(ctx, (s) => s.recordCrossings(requestId));
      if (reached.length > 0) {
        logger.info({ companyId: ctx.companyId, thresholds: reached }, "AI usage warning reached");
      }
    } catch (err) {
      logger.error({ err }, "could not record AI usage warnings");
    }
  }

  const gate: UsageGate = {
    async assertAiAvailable(ctx, feature) {
      const state = await loadState(ctx);
      if (!toFeatureMap(state.features)[feature]) throw notInPlan();
      if (unitsOf(state).level === "exhausted") {
        logger.info({ companyId: ctx.companyId, feature }, "AI call refused: allowance used up");
        throw allowanceExhausted();
      }
    },

    async recordSearch(ctx, usage, requestId) {
      try {
        await store.asTenant(ctx, async (s) => {
          const price = (await s.listActivePrices("voyage")).find((p) => p.modelId === usage.model);
          if (!price) {
            logger.error({ model: usage.model }, "no price row for the embedding model: search not metered");
            return;
          }
          const cost = toCost(
            costMicroUsd(price, { inputTokens: Math.max(0, Math.round(usage.totalTokens)) }),
            price.usdZarRate,
          );
          await s.recordUsage({
            eventType: "query_embedding",
            provider: "voyage",
            modelId: usage.model,
            priceId: price.id,
            inputTokens: Math.max(0, Math.round(usage.totalTokens)),
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: cost.usd,
            costZar: cost.zar,
            latencyMs: usage.latencyMs,
            outcome: "ok",
            idempotencyKey: `embed-search:${randomUUID()}`,
          });
        });
      } catch (err) {
        logger.error({ err }, "could not meter a knowledge search");
        return;
      }
      await afterUsage(ctx, requestId);
    },

    afterUsage,
  };

  return {
    ...gate,
    gate,

    /** Route guard: the company's plan must include `feature` (cached briefly; the AI gate re-checks fresh). */
    requireFeature(feature: PlanFeature): RequestHandler {
      return async (req, _res, next) => {
        try {
          const features = await featuresOf(requireTenant(req));
          if (!features[feature]) throw notInPlan();
          next();
        } catch (err) {
          next(err);
        }
      };
    },

    async companyUsage(ctx: TenantContext): Promise<CompanyUsageResponse> {
      const s = await loadState(ctx);
      return {
        periodStart: s.periodStart.toISOString(),
        periodEnd: s.periodEnd.toISOString(),
        plan:
          s.planCode && s.planName && s.planVersion && s.planStatus && s.subscriptionStatus
            ? {
                code: s.planCode,
                name: s.planName,
                version: s.planVersion,
                status: s.planStatus,
                subscriptionStatus: s.subscriptionStatus,
              }
            : null,
        seats: { cap: s.seatCap, members: s.seatsUsed, pendingInvites: s.pendingInvites },
        units: unitsOf(s),
        features: toFeatureMap(s.features),
      };
    },

    /** For every member: what the UI may offer. Units and seats are not included (admins use /usage). */
    async entitlements(ctx: TenantContext): Promise<EntitlementsResponse> {
      const s = await loadState(ctx);
      const features = toFeatureMap(s.features);
      const level = unitsOf(s).level;
      return { features, aiAvailable: features.assistant && level !== "exhausted", level };
    },

    async dashboard(ctx: TenantContext): Promise<CompanyDashboardResponse> {
      const [d, state] = await store.asTenant(
        ctx,
        async (s) => [await s.dashboard(), await s.state()] as const,
      );
      return {
        ...d,
        periodStart: state.periodStart.toISOString(),
        abstentionReasons: d.abstentionReasons.map((a) => ({
          reason: a.reason as AbstainReason,
          count: a.count,
        })),
        unitsByDay: d.unitsByDay.map((u) => ({ day: u.day, units: unitsString(u.units) })),
      };
    },

    // ── Platform owner (OwenTech) ──

    async platformUsage(user: UserContext, requestId: string): Promise<PlatformUsageResponse> {
      const rows = await store.asPlatform(user, (s) => s.overview(requestId));
      const companies = rows.map(toPlatformCompany);
      return {
        periodStart: (rows[0]?.periodStart ?? now()).toISOString(),
        companies,
        totals: {
          companies: companies.length,
          seats: companies.reduce((n, c) => n + c.seats.members, 0),
          units: unitsString(addDecimals(rows.map((r) => r.unitsUsed))),
          costZar: moneyString(addDecimals(rows.map((r) => r.costZar))),
          monthlyFeesZar: moneyString(
            addDecimals(
              rows.filter((r) => r.companyStatus !== "cancelled").map((r) => r.monthlyFeeZar ?? "0"),
            ),
          ),
        },
      };
    },

    async setSubscription(
      user: UserContext,
      companyId: string,
      body: SetSubscriptionRequest,
      requestId: string,
    ): Promise<void> {
      await store.asPlatform(user, (s) => s.setSubscription({ companyId, ...body, requestId }));
      featureCache.delete(companyId);
    },

    async addUsageBlock(
      user: UserContext,
      companyId: string,
      body: AddUsageBlockRequest,
      requestId: string,
    ): Promise<UsageBlock> {
      const b = await store.asPlatform(user, (s) =>
        s.addBlock({ companyId, blocks: body.blocks, note: body.note || null, requestId }),
      );
      return toUsageBlock(b);
    },

    async listUsageBlocks(user: UserContext, companyId: string): Promise<{ blocks: UsageBlock[] }> {
      const blocks = await store.asPlatform(user, (s) => s.listBlocks(companyId));
      return { blocks: blocks.map(toUsageBlock) };
    },

    async voidUsageBlock(user: UserContext, companyId: string, blockId: string, requestId: string) {
      await store.asPlatform(user, (s) => s.voidBlock(companyId, blockId, requestId));
    },

    async platformHealth(user: UserContext): Promise<PlatformHealthResponse> {
      const { alerts, ...jobs } = await store.asPlatform(user, (s) => s.health());
      return {
        jobs: { ...jobs, lastFinishedAt: jobs.lastFinishedAt?.toISOString() ?? null },
        alerts: {
          ...alerts,
          configured: alertsConfigured,
          lastSentAt: alerts.lastSentAt?.toISOString() ?? null,
        },
      };
    },
  };
}

export type UsageService = ReturnType<typeof createUsageService>;
