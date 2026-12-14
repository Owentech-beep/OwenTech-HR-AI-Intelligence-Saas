import { incidentWebhookPayloadSchema, type IncidentWebhookPayload } from "@owentech/shared";

/**
 * M8 allowlist sanitiser (threat model T11). The database already builds the outbox payload from allowlisted
 * columns; this is the second check, right before anything leaves the system:
 *   - only the fields below are copied (anything else in the stored payload is ignored);
 *   - the result must pass the strict shared schema, which allows free text only in `summary`;
 *   - `summary` is scrubbed of anything that looks like an email address, key, token, long number or a
 *     stack-trace line, in case the catalogue wording was ever edited carelessly.
 * Returns null when the payload isn't safe to send.
 */

export interface PayloadContext {
  environment: IncidentWebhookPayload["environment"];
  appUrl: string;
  sentAt: Date;
}

const SCRUBBERS: RegExp[] = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, // email addresses
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(\.[A-Za-z0-9_-]+)?/g, // JWTs
  /\b(sk-ant-|sb_secret_|sb_publishable_|ghp_|github_pat_|re_)[A-Za-z0-9_-]{6,}/g, // provider keys
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, // auth headers
  /postgres(ql)?:\/\/\S+/gi, // connection strings
  /\b\d{6,}\b/g, // ID numbers, account numbers, phone numbers
  /\s+at\s+\S+\s+\(?[^)\s]+:\d+:\d+\)?/g, // stack-trace frames
];

export function scrubSummary(text: string): string {
  let out = text;
  for (const re of SCRUBBERS) out = out.replace(re, "[removed]");
  return out.replace(/\s+/g, " ").trim().slice(0, 200);
}

const pick = (o: Record<string, unknown>, k: string): unknown => (k in o ? o[k] : undefined);

export function buildWebhookPayload(stored: unknown, ctx: PayloadContext): IncidentWebhookPayload | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const s = stored as Record<string, unknown>;
  const incidentId = pick(s, "incidentId");
  const summary = pick(s, "summary");
  const candidate = {
    version: 1 as const,
    incidentId,
    shortId: pick(s, "shortId"),
    fingerprint: pick(s, "fingerprint"),
    severity: pick(s, "severity"),
    service: pick(s, "service"),
    eventType: pick(s, "eventType"),
    detailCode: pick(s, "detailCode") ?? null,
    summary: typeof summary === "string" ? scrubSummary(summary) : summary,
    companyId: pick(s, "companyId") ?? null,
    occurrenceCount: pick(s, "occurrenceCount"),
    firstSeenAt: toIso(pick(s, "firstSeenAt")),
    lastSeenAt: toIso(pick(s, "lastSeenAt")),
    correlationId: pick(s, "correlationId") ?? null,
    followUp: pick(s, "followUp") === true,
    environment: ctx.environment,
    dashboardUrl: `${ctx.appUrl.replace(/\/+$/, "")}/platform${typeof incidentId === "string" ? `#incident-${incidentId}` : ""}`,
    sentAt: ctx.sentAt.toISOString(),
  };
  const parsed = incidentWebhookPayloadSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Postgres jsonb timestamps arrive as "2026-12-14T09:30:00.123456+00:00"; normalise to ISO with offset. */
function toIso(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}
