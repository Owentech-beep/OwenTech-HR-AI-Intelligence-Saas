import { randomUUID } from "node:crypto";
import type { PlanFeature, SubscriptionStatus } from "@owentech/shared";
import { formatScaled, toScaled, type ModelPrice } from "../../src/ai/pricing";
import type { UsageEventInput } from "../../src/assistant/types";
import type { TenantContext, UserContext } from "../../src/tenancy/types";
import { mapUsageDbError } from "../../src/usage/pg-store";
import { unitsString } from "../../src/usage/levels";
import type {
  DashboardRecord,
  PlatformCompanyUsageRecord,
  PlatformUsageScope,
  UsageBlockRecord,
  UsageScope,
  UsageStateRecord,
  UsageStore,
} from "../../src/usage/types";
import { TEST_PRICES } from "./fake-assistant";

/**
 * In-memory stand-in for migration 0016's functions (company_usage_state, usage_record_crossings, the platform
 * functions). Units follow the same rule as the database trigger: cost in ZAR ÷ R0.117048, rounded to 4 places.
 * Usage comes from the events this store records (test searches) plus any linked sources (the assistant
 * world's events) plus a manual baseline per company.
 */

export const TEST_ZAR_PER_UNIT = "0.117048";

/** The 0016 trigger's maths: round(cost_zar / zar_per_unit, 4). */
export function unitsForCost(costZar: string, zarPerUnit = TEST_ZAR_PER_UNIT): string {
  const cost = toScaled(costZar, 6);
  const rate = toScaled(zarPerUnit, 6);
  return formatScaled((cost * 10_000n + rate / 2n) / rate, 4);
}

const ALL_FEATURES: Record<PlanFeature, boolean> = {
  assistant: true,
  knowledge: true,
  hr_requests: true,
  email_notifications: true,
  usage_dashboard: true,
};

export interface FakeCompanyPlan {
  subscriptionStatus: SubscriptionStatus | null;
  planCode: string;
  planName: string;
  planVersion: number;
  monthlyFeeZar: string;
  allowance: number;
  seatCap: number | null;
  features: Partial<Record<PlanFeature, boolean>>;
  blockSize: number;
  blockPriceZar: string;
}

export const ESSENTIAL_PLAN: FakeCompanyPlan = {
  subscriptionStatus: "trial",
  planCode: "essential",
  planName: "Essential",
  planVersion: 1,
  monthlyFeeZar: "2999.00",
  allowance: 1000,
  seatCap: 50,
  features: { ...ALL_FEATURES },
  blockSize: 1000,
  blockPriceZar: "599.00",
};

type MeteredEvent = { companyId: string; costZar: string; eventType: UsageEventInput["eventType"] };

const dbError = (code: string) => Object.assign(new Error(`db ${code}`), { code });

export class FakeUsageWorld {
  /** Per-company plan; companies not listed are on ESSENTIAL_PLAN. */
  plans = new Map<string, FakeCompanyPlan>();
  /** Manual baseline of units already used this month (decimal strings). */
  baseline = new Map<string, string>();
  /** Other places events are recorded (e.g. the assistant world's usage rows). */
  sources: (() => MeteredEvent[])[] = [];
  /** Events recorded through this store (admin test searches). */
  events: (UsageEventInput & { companyId: string; userId: string | null })[] = [];
  blocks: (UsageBlockRecord & { companyId: string })[] = [];
  alerts = new Set<string>();
  emailJobs: { companyId: string; threshold: number; recipients: string[]; idempotencyKey: string }[] = [];
  /** Company admins (recipients of the warning emails). */
  admins = new Map<string, string[]>();
  seats = new Map<string, { members: number; pendingInvites: number }>();
  names = new Map<string, string>();
  platformAdmins = new Set<string>();
  dashboards = new Map<string, DashboardRecord>();
  audit: { companyId: string | null; action: string }[] = [];
  prices: ModelPrice[] = [...TEST_PRICES];
  /** Set to make every crossings call fail (tests that the API survives it). */
  failCrossings = false;
  periodStart = new Date("2026-11-30T22:00:00.000Z"); // 1 Dec 2026, 00:00 SAST
  periodEnd = new Date("2026-12-31T22:00:00.000Z");

  plan(companyId: string): FakeCompanyPlan {
    return this.plans.get(companyId) ?? ESSENTIAL_PLAN;
  }

  setPlan(companyId: string, patch: Partial<FakeCompanyPlan>) {
    this.plans.set(companyId, { ...this.plan(companyId), ...patch });
  }

  usedUnits(companyId: string): string {
    let total = toScaled(unitsString(this.baseline.get(companyId) ?? "0"), 4);
    const all: MeteredEvent[] = [
      ...this.events.map((e) => ({ companyId: e.companyId, costZar: e.costZar, eventType: e.eventType })),
      ...this.sources.flatMap((s) => s()),
    ];
    for (const e of all) {
      if (e.companyId !== companyId || e.eventType === "document_embedding") continue;
      total += toScaled(unitsForCost(e.costZar), 4);
    }
    return formatScaled(total, 4);
  }

  blockUnits(companyId: string): number {
    return this.blocks
      .filter((b) => b.companyId === companyId && b.status === "active")
      .reduce((n, b) => n + b.units, 0);
  }

  private state(companyId: string): UsageStateRecord {
    const p = this.plan(companyId);
    const seats = this.seats.get(companyId) ?? { members: 1, pendingInvites: 0 };
    const has = p.subscriptionStatus !== null;
    return {
      subscriptionStatus: p.subscriptionStatus,
      planCode: has ? p.planCode : null,
      planName: has ? p.planName : null,
      planVersion: has ? p.planVersion : null,
      planStatus: has ? "draft" : null,
      features: has ? { ...p.features } : {},
      seatCap: has ? p.seatCap : 0,
      seatsUsed: seats.members,
      pendingInvites: seats.pendingInvites,
      unitAllowance: has ? p.allowance : 0,
      blockUnits: this.blockUnits(companyId),
      unitsUsed: this.usedUnits(companyId),
      periodStart: this.periodStart,
      periodEnd: this.periodEnd,
    };
  }

  private requirePlatform(user: UserContext) {
    if (!this.platformAdmins.has(user.userId)) throw dbError("OTPA1");
  }

  private scope(ctx: TenantContext): UsageScope {
    const cid = ctx.companyId;
    return {
      ctx,
      state: async () => this.state(cid),
      recordCrossings: async () => {
        if (this.failCrossings) throw new Error("crossings failed");
        const s = this.state(cid);
        const total = s.unitAllowance + s.blockUnits;
        if (total <= 0) return [];
        const used = toScaled(s.unitsUsed, 4);
        const reached: number[] = [];
        for (const t of [80, 100]) {
          if (used * 100n < BigInt(total) * BigInt(t) * 10_000n) continue;
          const key = `${cid}:${t}`;
          if (this.alerts.has(key)) continue;
          this.alerts.add(key);
          const recipients = this.admins.get(cid) ?? [];
          if (recipients.length > 0) {
            this.emailJobs.push({
              companyId: cid,
              threshold: t,
              recipients,
              idempotencyKey: `usage-threshold:2026-12:${t}`,
            });
          }
          this.audit.push({ companyId: cid, action: "usage.threshold_reached" });
          reached.push(t);
        }
        return reached;
      },
      dashboard: async () => {
        if (!["company_admin", "hr_manager"].includes(ctx.role)) throw dbError("OTNF1");
        return (
          this.dashboards.get(cid) ?? {
            activeUsers: 0,
            documentsByStatus: {},
            requestsByStatus: {},
            requestsCreated: 0,
            medianFirstResponseHours: null,
            answers: { answered: 0, abstained: 0 },
            abstentionReasons: [],
            feedback: { helpful: 0, notHelpful: 0 },
            unitsByDay: [],
            recentChanges: [],
          }
        );
      },
      listActivePrices: async (provider) => this.prices.filter((p) => p.provider === provider),
      recordUsage: async (e) => {
        if (this.events.some((x) => x.companyId === cid && x.idempotencyKey === e.idempotencyKey)) {
          throw dbError("23505");
        }
        this.events.push({ ...e, companyId: cid, userId: ctx.userId });
      },
    };
  }

  private platformScope(user: UserContext): PlatformUsageScope {
    return {
      overview: async () => {
        this.requirePlatform(user);
        this.audit.push({ companyId: null, action: "platform.usage_viewed" });
        const ids = new Set([...this.plans.keys(), ...this.names.keys()]);
        return [...ids].map((cid): PlatformCompanyUsageRecord => {
          const s = this.state(cid);
          const p = this.plan(cid);
          const cost = [...this.events, ...this.sources.flatMap((f) => f())]
            .filter((e) => e.companyId === cid)
            .reduce((n, e) => n + toScaled(e.costZar, 6), 0n);
          return {
            companyId: cid,
            name: this.names.get(cid) ?? "Company",
            slug: "company",
            companyStatus: "active",
            subscriptionStatus: s.subscriptionStatus,
            planCode: s.planCode,
            planName: s.planName,
            planVersion: s.planVersion,
            monthlyFeeZar: s.planCode ? p.monthlyFeeZar : null,
            seatCap: s.seatCap,
            seatsUsed: s.seatsUsed,
            pendingInvites: s.pendingInvites,
            unitAllowance: s.unitAllowance,
            blockUnits: s.blockUnits,
            unitsUsed: s.unitsUsed,
            costZar: formatScaled(cost, 6),
            hasOverrides: false,
            periodStart: s.periodStart,
          };
        });
      },
      setSubscription: async (i) => {
        this.requirePlatform(user);
        if (!["essential", "professional", "business"].includes(i.planCode)) throw dbError("OTPL1");
        this.setPlan(i.companyId, {
          planCode: i.planCode,
          subscriptionStatus: i.status,
          ...(i.unitOverride !== null ? { allowance: i.unitOverride } : {}),
          ...(i.seatOverride !== null ? { seatCap: i.seatOverride } : {}),
        });
        this.audit.push({ companyId: i.companyId, action: "subscription.changed" });
      },
      addBlock: async (i) => {
        this.requirePlatform(user);
        const p = this.plan(i.companyId);
        const block = {
          id: randomUUID(),
          companyId: i.companyId,
          periodStart: this.periodStart,
          units: p.blockSize * i.blocks,
          priceZar: (Number(p.blockPriceZar) * i.blocks).toFixed(2),
          status: "active" as const,
          note: i.note,
          createdAt: new Date(),
        };
        this.blocks.push(block);
        this.audit.push({ companyId: i.companyId, action: "usage_block.granted" });
        return block;
      },
      listBlocks: async (companyId) => {
        this.requirePlatform(user);
        return this.blocks.filter((b) => b.companyId === companyId);
      },
      voidBlock: async (companyId, blockId) => {
        this.requirePlatform(user);
        const b = this.blocks.find(
          (x) => x.companyId === companyId && x.id === blockId && x.status === "active",
        );
        if (!b) throw dbError("OTNF1");
        b.status = "void";
      },
      health: async () => {
        this.requirePlatform(user);
        return {
          queued: 0,
          running: 0,
          failedLast24h: 0,
          deadLast24h: 0,
          oldestQueuedSeconds: null,
          lastFinishedAt: null,
          alerts: {
            pending: 0,
            retrying: 0,
            deadLetter: 0,
            oldestPendingSeconds: null,
            openIncidents: 0,
            lastSentAt: null,
          },
        };
      },
    };
  }

  store(): UsageStore {
    const guard = async <T>(p: Promise<T>): Promise<T> => {
      try {
        return await p;
      } catch (err) {
        throw mapUsageDbError(err);
      }
    };
    return {
      asTenant: (ctx, fn) => guard(fn(this.scope(ctx))),
      asPlatform: (user, fn) => guard(fn(this.platformScope(user))),
    };
  }
}
