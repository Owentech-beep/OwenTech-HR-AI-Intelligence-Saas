import { z } from "zod";
import { abstainReasonSchema } from "./assistant";
import { decimalStringSchema } from "./plans";
import { companyStatusSchema } from "./tenancy";

/**
 * M7: plans, entitlements and usage (M7 plan §5–§8, Technical Spec §9, PRD §5.5/§5.6/§5.8).
 *
 * Limits and prices come from the server (plan_catalog via the API); the UI only displays them. Units are
 * decimal strings exactly as stored (numeric, up to 4 places), never floats. Customers see units, never the
 * rand cost of AI calls: provider cost appears only in the platform (OwenTech) responses.
 */

/** Feature switches stored in plan_catalog.features_json and checked on the server. */
export const PLAN_FEATURES = [
  "assistant",
  "knowledge",
  "hr_requests",
  "email_notifications",
  "usage_dashboard",
] as const;
export const planFeatureSchema = z.enum(PLAN_FEATURES);
export type PlanFeature = z.infer<typeof planFeatureSchema>;

/** ok < 80% ≤ warning < 100% ≤ exhausted (of the plan allowance plus paid blocks). */
export const USAGE_LEVELS = ["ok", "warning", "exhausted"] as const;
export const usageLevelSchema = z.enum(USAGE_LEVELS);
export type UsageLevel = z.infer<typeof usageLevelSchema>;

export const SUBSCRIPTION_STATUSES = ["trial", "active", "past_due"] as const;
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  trial: "Trial",
  active: "Active",
  past_due: "Payment overdue",
};

/** Up to 4 decimal places (standard units). */
export const unitsStringSchema = z.string().regex(/^\d+(\.\d{1,4})?$/);
const isoDateTime = z.iso.datetime({ offset: true });

export const featureMapSchema = z.record(planFeatureSchema, z.boolean());
export type FeatureMap = z.infer<typeof featureMapSchema>;

const planSummarySchema = z.object({
  code: z.string(),
  name: z.string(),
  version: z.number().int().min(1),
  /** "draft" = launch pricing still being validated with pilot customers. */
  status: z.enum(["draft", "active", "retired"]),
  subscriptionStatus: subscriptionStatusSchema,
});

export const unitUsageSchema = z.object({
  /** The plan's monthly allowance (or the company's contracted override). */
  allowance: z.number().int().nonnegative(),
  /** Paid extra units added for this month. */
  blockUnits: z.number().int().nonnegative(),
  /** allowance + blockUnits. */
  total: z.number().int().nonnegative(),
  used: unitsStringSchema,
  /** Used as a percentage of total, one decimal (display only; the server decides the level). */
  percent: z.number().nonnegative(),
  level: usageLevelSchema,
});
export type UnitUsage = z.infer<typeof unitUsageSchema>;

/** GET /company/usage (company admins and HR managers). */
export const companyUsageResponseSchema = z.object({
  periodStart: isoDateTime,
  periodEnd: isoDateTime,
  /** null when the company has no current subscription (nothing is allowed until OwenTech sets one). */
  plan: planSummarySchema.nullable(),
  seats: z.object({
    /** null = unlimited (contracted plan). */
    cap: z.number().int().nonnegative().nullable(),
    members: z.number().int().nonnegative(),
    pendingInvites: z.number().int().nonnegative(),
  }),
  units: unitUsageSchema,
  features: featureMapSchema,
});
export type CompanyUsageResponse = z.infer<typeof companyUsageResponseSchema>;

/** GET /company/entitlements (every member): what the UI may offer; the API still enforces it. */
export const entitlementsResponseSchema = z.object({
  features: featureMapSchema,
  /** false when the allowance is used up or the plan has no assistant. */
  aiAvailable: z.boolean(),
  level: usageLevelSchema,
});
export type EntitlementsResponse = z.infer<typeof entitlementsResponseSchema>;

/** GET /company/dashboard (company admins and HR managers): totals and safe labels only. */
export const companyDashboardResponseSchema = z.object({
  periodStart: isoDateTime,
  activeUsers: z.number().int().nonnegative(),
  documentsByStatus: z.record(z.string(), z.number().int().nonnegative()),
  requestsByStatus: z.record(z.string(), z.number().int().nonnegative()),
  requestsCreated: z.number().int().nonnegative(),
  /** Median hours to the first HR response, requests from the last 90 days; null when there are none. */
  medianFirstResponseHours: z.number().nonnegative().nullable(),
  answers: z.object({ answered: z.number().int().nonnegative(), abstained: z.number().int().nonnegative() }),
  abstentionReasons: z.array(z.object({ reason: abstainReasonSchema, count: z.number().int().positive() })),
  feedback: z.object({ helpful: z.number().int().nonnegative(), notHelpful: z.number().int().nonnegative() }),
  unitsByDay: z.array(z.object({ day: z.iso.date(), units: unitsStringSchema })),
  recentChanges: z.array(
    z.object({ action: z.string(), targetType: z.string().nullable(), at: isoDateTime }),
  ),
});
export type CompanyDashboardResponse = z.infer<typeof companyDashboardResponseSchema>;

/** Plain-word labels for the audit actions the dashboard shows. Unknown actions fall back to the raw name. */
export const CHANGE_LABELS: Record<string, string> = {
  "document.upload_created": "Document uploaded",
  "document.ingest_requested": "Document sent for processing",
  "document.activated": "Document ready to search",
  "document.embedded": "Document re-indexed",
  "document.archived": "Document archived",
  "document.ingest_failed": "Document could not be processed",
  "document.updated": "Document details changed",
  "document.version_created": "New document version uploaded",
  "invitation.created": "Invitation sent",
  "invitation.resent": "Invitation resent",
  "invitation.revoked": "Invitation withdrawn",
  "invitation.accepted": "Invitation accepted",
  "membership.created": "Member added",
  "membership.role_changed": "Member's role changed",
  "membership.deactivated": "Member deactivated",
  "membership.reactivated": "Member reactivated",
  "company.created": "Workspace created",
  "company.updated": "Company settings changed",
  "company.suspended": "Workspace suspended",
  "company.reactivated": "Workspace reactivated",
  "subscription.changed": "Plan changed",
  "usage_block.granted": "Extra AI units added",
  "usage_block.voided": "Extra AI units removed",
  "usage.threshold_reached": "AI usage warning",
};

// ── Platform (OwenTech) ──────────────────────────────────────────────────────

export const platformCompanyUsageSchema = z.object({
  companyId: z.uuid(),
  name: z.string(),
  slug: z.string(),
  companyStatus: companyStatusSchema,
  plan: planSummarySchema.omit({ status: true }).extend({ monthlyFeeZar: decimalStringSchema }).nullable(),
  seats: z.object({
    cap: z.number().int().nonnegative().nullable(),
    members: z.number().int().nonnegative(),
    pendingInvites: z.number().int().nonnegative(),
  }),
  units: unitUsageSchema,
  /** Estimated provider cost this month in ZAR, every metered call (document embeddings included). */
  costZar: z.string().regex(/^\d+(\.\d{1,2})?$/),
  /** Cost as a percentage of the monthly fee, one decimal; null without a fee. Guardrail: 20%. */
  costPercentOfFee: z.number().nonnegative().nullable(),
  overGuardrail: z.boolean(),
  hasOverrides: z.boolean(),
});
export type PlatformCompanyUsage = z.infer<typeof platformCompanyUsageSchema>;

/** Direct AI cost should stay at or below this share of subscription revenue (cost-and-usage-control). */
export const COST_GUARDRAIL_PERCENT = 20;

export const platformUsageResponseSchema = z.object({
  periodStart: isoDateTime,
  companies: z.array(platformCompanyUsageSchema),
  totals: z.object({
    companies: z.number().int().nonnegative(),
    seats: z.number().int().nonnegative(),
    units: unitsStringSchema,
    costZar: z.string(),
    monthlyFeesZar: z.string(),
  }),
});
export type PlatformUsageResponse = z.infer<typeof platformUsageResponseSchema>;

export const setSubscriptionRequestSchema = z
  .object({
    planCode: z.string().regex(/^[a-z][a-z0-9_]*$/),
    planVersion: z.number().int().min(1),
    status: subscriptionStatusSchema,
    /** null = use the plan's value. */
    seatOverride: z.number().int().min(0).max(100_000).nullable(),
    unitOverride: z.number().int().min(0).max(10_000_000).nullable(),
  })
  .strict();
export type SetSubscriptionRequest = z.infer<typeof setSubscriptionRequestSchema>;

export const addUsageBlockRequestSchema = z
  .object({
    blocks: z.number().int().min(1).max(20),
    note: z.string().trim().max(200).optional(),
  })
  .strict();
export type AddUsageBlockRequest = z.infer<typeof addUsageBlockRequestSchema>;

export const usageBlockSchema = z.object({
  id: z.uuid(),
  periodStart: isoDateTime,
  units: z.number().int().positive(),
  priceZar: decimalStringSchema,
  status: z.enum(["active", "void"]),
  note: z.string().nullable(),
  createdAt: isoDateTime,
});
export type UsageBlock = z.infer<typeof usageBlockSchema>;

/** POST /platform/companies/:companyId/usage-blocks (201). */
export const addUsageBlockResponseSchema = z.object({ block: usageBlockSchema });
export type AddUsageBlockResponse = z.infer<typeof addUsageBlockResponseSchema>;

export const usageBlocksResponseSchema = z.object({ blocks: z.array(usageBlockSchema) });
export type UsageBlocksResponse = z.infer<typeof usageBlocksResponseSchema>;

export const platformHealthResponseSchema = z.object({
  jobs: z.object({
    queued: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    failedLast24h: z.number().int().nonnegative(),
    deadLast24h: z.number().int().nonnegative(),
    oldestQueuedSeconds: z.number().int().nonnegative().nullable(),
    lastFinishedAt: isoDateTime.nullable(),
  }),
  /** M8 alert delivery. `configured` is false until the n8n webhook settings are in place. */
  alerts: z.object({
    configured: z.boolean(),
    pending: z.number().int().nonnegative(),
    retrying: z.number().int().nonnegative(),
    deadLetter: z.number().int().nonnegative(),
    oldestPendingSeconds: z.number().int().nonnegative().nullable(),
    openIncidents: z.number().int().nonnegative(),
    lastSentAt: isoDateTime.nullable(),
  }),
});
export type PlatformHealthResponse = z.infer<typeof platformHealthResponseSchema>;
