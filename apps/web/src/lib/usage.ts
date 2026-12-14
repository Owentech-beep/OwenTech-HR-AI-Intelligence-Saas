import {
  CHANGE_LABELS,
  companyDashboardResponseSchema,
  companyUsageResponseSchema,
  entitlementsResponseSchema,
  platformHealthResponseSchema,
  platformUsageResponseSchema,
  addUsageBlockResponseSchema,
  usageBlocksResponseSchema,
  type AddUsageBlockRequest,
  type CompanyDashboardResponse,
  type CompanyUsageResponse,
  type EntitlementsResponse,
  type PlatformHealthResponse,
  type PlatformUsageResponse,
  type SetSubscriptionRequest,
  type UsageBlock,
  type UsageLevel,
  platformIncidentsResponseSchema,
  type IncidentListStatus,
  type PlatformIncident,
} from "@owentech/shared";
import { apiGet, apiPost, apiPostNoContent, apiPutNoContent, type ApiRequestOptions } from "./api";

/** M7: plans, usage and the OwenTech platform page. Numbers and limits always come from the API. */

export function fetchEntitlements(options: ApiRequestOptions): Promise<EntitlementsResponse> {
  return apiGet("/company/entitlements", entitlementsResponseSchema, options);
}

export function fetchCompanyUsage(options: ApiRequestOptions): Promise<CompanyUsageResponse> {
  return apiGet("/company/usage", companyUsageResponseSchema, options);
}

export function fetchCompanyDashboard(options: ApiRequestOptions): Promise<CompanyDashboardResponse> {
  return apiGet("/company/dashboard", companyDashboardResponseSchema, options);
}

// Platform calls send no company selection: they are not about the company the owner is working in.
const platform = (o: ApiRequestOptions): ApiRequestOptions => ({ ...o, companyId: null });

export function fetchPlatformUsage(options: ApiRequestOptions): Promise<PlatformUsageResponse> {
  return apiGet("/platform/usage", platformUsageResponseSchema, platform(options));
}

export function fetchPlatformHealth(options: ApiRequestOptions): Promise<PlatformHealthResponse> {
  return apiGet("/platform/health", platformHealthResponseSchema, platform(options));
}

export function setSubscription(
  companyId: string,
  body: SetSubscriptionRequest,
  options: ApiRequestOptions,
): Promise<void> {
  return apiPutNoContent(`/platform/companies/${companyId}/subscription`, body, platform(options));
}

export function listUsageBlocks(companyId: string, options: ApiRequestOptions): Promise<UsageBlock[]> {
  return apiGet(
    `/platform/companies/${companyId}/usage-blocks`,
    usageBlocksResponseSchema,
    platform(options),
  ).then((r) => r.blocks);
}

export async function addUsageBlock(
  companyId: string,
  body: AddUsageBlockRequest,
  options: ApiRequestOptions,
): Promise<UsageBlock> {
  const r = await apiPost(
    `/platform/companies/${companyId}/usage-blocks`,
    body,
    addUsageBlockResponseSchema,
    platform(options),
  );
  return r.block;
}

export function voidUsageBlock(
  companyId: string,
  blockId: string,
  options: ApiRequestOptions,
): Promise<void> {
  return apiPostNoContent(
    `/platform/companies/${companyId}/usage-blocks/${blockId}/void`,
    {},
    platform(options),
  );
}

// ── M8 incidents (platform admins) ──────────────────────────────────────────

export async function fetchIncidents(
  status: IncidentListStatus,
  options: ApiRequestOptions,
): Promise<PlatformIncident[]> {
  const r = await apiGet(
    `/platform/incidents?status=${status}`,
    platformIncidentsResponseSchema,
    platform(options),
  );
  return r.incidents;
}

export function resolveIncident(id: string, note: string, options: ApiRequestOptions): Promise<void> {
  return apiPostNoContent(`/platform/incidents/${id}/resolve`, { note }, platform(options));
}

export function retryIncidentAlert(id: string, options: ApiRequestOptions): Promise<void> {
  return apiPostNoContent(`/platform/incidents/${id}/retry-alert`, {}, platform(options));
}

// ── Display helpers ──────────────────────────────────────────────────────────

const unitFormat = new Intl.NumberFormat("en-ZA", { maximumFractionDigits: 2 });
const randFormat = new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR" });

/** "850.1235" → "850,12" in South African formatting (shown to two decimals; the API keeps four). */
export function formatUnits(units: string | number): string {
  return unitFormat.format(Number(units));
}

/** "2999.00" → "R 2 999,00" in South African formatting. */
export function formatRand(amount: string): string {
  return randFormat.format(Number(amount));
}

/** "1 Dec 2026" style, in South African time. */
export function formatDay(iso: string): string {
  return new Intl.DateTimeFormat("en-ZA", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Johannesburg",
  }).format(new Date(iso));
}

/** "14 Dec 2026, 10:05" in South African time. */
export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-ZA", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Johannesburg",
  }).format(new Date(iso));
}

/** "December 2026" for the usage month that starts at `periodStart`. */
export function formatMonth(periodStart: string): string {
  return new Intl.DateTimeFormat("en-ZA", {
    month: "long",
    year: "numeric",
    timeZone: "Africa/Johannesburg",
  }).format(new Date(periodStart));
}

export function changeLabel(action: string): string {
  return CHANGE_LABELS[action] ?? action.replace(/[._]/g, " ");
}

export const LEVEL_COPY: Record<UsageLevel, { title: string; body: string } | null> = {
  ok: null,
  warning: {
    title: "Your company has used over 80% of this month’s AI allowance",
    body: "When it runs out, the HR assistant pauses until next month. HR requests keep working. Contact OwenTech to add extra units.",
  },
  exhausted: {
    title: "This month’s AI allowance is used up",
    body: "The HR assistant is paused until next month unless OwenTech adds extra units. HR requests keep working.",
  },
};

/** Fill each of the month's days so the chart has no gaps (days without usage show as 0). */
export function dailySeries(
  periodStart: string,
  days: { day: string; units: string }[],
  today: Date,
): { day: string; units: number }[] {
  const byDay = new Map(days.map((d) => [d.day, Number(d.units)]));
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }); // YYYY-MM-DD
  const first = fmt.format(new Date(periodStart));
  const last = fmt.format(today);
  const out: { day: string; units: number }[] = [];
  const cursor = new Date(`${first}T12:00:00Z`);
  for (let i = 0; i < 31; i++) {
    const key = cursor.toISOString().slice(0, 10);
    if (key > last || key.slice(0, 7) !== first.slice(0, 7)) break;
    out.push({ day: key, units: byDay.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}
