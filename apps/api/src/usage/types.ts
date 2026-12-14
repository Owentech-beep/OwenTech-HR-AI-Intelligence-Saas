import type { CompanyDashboardResponse, PlanFeature, SubscriptionStatus } from "@owentech/shared";
import type { ModelPrice } from "../ai/pricing";
import type { UsageEventInput } from "../assistant/types";
import type { TenantContext, UserContext } from "../tenancy/types";

/** app.company_usage_state(): the current company's plan, limits and this month's usage. */
export interface UsageStateRecord {
  subscriptionStatus: SubscriptionStatus | null;
  planCode: string | null;
  planName: string | null;
  planVersion: number | null;
  planStatus: "draft" | "active" | "retired" | null;
  features: Partial<Record<PlanFeature, boolean>>;
  seatCap: number | null;
  seatsUsed: number;
  pendingInvites: number;
  unitAllowance: number;
  blockUnits: number;
  /** Decimal string. */
  unitsUsed: string;
  periodStart: Date;
  periodEnd: Date;
}

export type DashboardRecord = Omit<CompanyDashboardResponse, "periodStart" | "unitsByDay"> & {
  unitsByDay: { day: string; units: string }[];
};

export interface PlatformCompanyUsageRecord {
  companyId: string;
  name: string;
  slug: string;
  companyStatus: "trial" | "active" | "suspended" | "cancelled";
  subscriptionStatus: SubscriptionStatus | null;
  planCode: string | null;
  planName: string | null;
  planVersion: number | null;
  /** Decimal string. */
  monthlyFeeZar: string | null;
  seatCap: number | null;
  seatsUsed: number;
  pendingInvites: number;
  unitAllowance: number;
  blockUnits: number;
  unitsUsed: string;
  costZar: string;
  hasOverrides: boolean;
  periodStart: Date;
}

export interface UsageBlockRecord {
  id: string;
  periodStart: Date;
  units: number;
  priceZar: string;
  status: "active" | "void";
  note: string | null;
  createdAt: Date;
}

export interface JobHealthRecord {
  queued: number;
  running: number;
  failedLast24h: number;
  deadLast24h: number;
  oldestQueuedSeconds: number | null;
  lastFinishedAt: Date | null;
  /** M8 alert delivery (notification_outbox) and open incidents. */
  alerts: {
    pending: number;
    retrying: number;
    deadLetter: number;
    oldestPendingSeconds: number | null;
    openIncidents: number;
    lastSentAt: Date | null;
  };
}

/** Tenant-scoped usage queries (app_api with the caller's company and user). */
export interface UsageScope {
  readonly ctx: TenantContext;
  state(): Promise<UsageStateRecord>;
  /** Records the 80%/100% warnings just reached (once per month each) and queues their emails. */
  recordCrossings(requestId: string): Promise<number[]>;
  dashboard(): Promise<DashboardRecord>;
  /** Price rows in effect now for this provider (newest version of each model). */
  listActivePrices(provider: "voyage"): Promise<ModelPrice[]>;
  recordUsage(event: UsageEventInput): Promise<void>;
}

/** Platform-owner queries: every function checks platform_admins itself. */
export interface PlatformUsageScope {
  overview(requestId: string): Promise<PlatformCompanyUsageRecord[]>;
  setSubscription(input: {
    companyId: string;
    planCode: string;
    planVersion: number;
    status: SubscriptionStatus;
    seatOverride: number | null;
    unitOverride: number | null;
    requestId: string;
  }): Promise<void>;
  addBlock(input: {
    companyId: string;
    blocks: number;
    note: string | null;
    requestId: string;
  }): Promise<UsageBlockRecord>;
  listBlocks(companyId: string): Promise<UsageBlockRecord[]>;
  voidBlock(companyId: string, blockId: string, requestId: string): Promise<void>;
  health(): Promise<JobHealthRecord>;
}

export interface UsageStore {
  asTenant<T>(ctx: TenantContext, fn: (scope: UsageScope) => Promise<T>): Promise<T>;
  asPlatform<T>(user: UserContext, fn: (scope: PlatformUsageScope) => Promise<T>): Promise<T>;
}
