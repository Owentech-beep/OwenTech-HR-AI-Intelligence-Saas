import { z } from "zod";

/** M8 incident alerts (docs/plans/m8-incident-alerts.md). OwenTech platform admins only. */

/** Event types the app reports. Severity, wording and thresholds live in the database catalogue. */
export const INCIDENT_EVENT_TYPES = [
  "api.unhandled_error",
  "ai.chat_provider_failed",
  "ai.embedding_job_dead",
  "knowledge.ingest_failed",
  "storage.unavailable",
  "email.delivery_dead",
  "usage.cost_guardrail",
  "usage.allowance_exhausted",
  "security.tenant_mismatch",
  "alerts.simulation",
] as const;
export const incidentEventTypeSchema = z.enum(INCIDENT_EVENT_TYPES);
export type IncidentEventType = z.infer<typeof incidentEventTypeSchema>;

export const INCIDENT_SEVERITIES = ["info", "warning", "error", "critical"] as const;
export const incidentSeveritySchema = z.enum(INCIDENT_SEVERITIES);
export type IncidentSeverity = z.infer<typeof incidentSeveritySchema>;

export const SEVERITY_LABELS: Record<IncidentSeverity, string> = {
  info: "Info",
  warning: "Warning",
  error: "Error",
  critical: "Critical",
};

export const INCIDENT_STATUSES = [
  "new",
  "notifying",
  "notified",
  "retrying",
  "dead_letter",
  "resolved",
] as const;
export const incidentStatusSchema = z.enum(INCIDENT_STATUSES);
export type IncidentStatus = z.infer<typeof incidentStatusSchema>;

export const ALERT_STATUSES = ["pending", "sent", "failed", "dead_letter", "cancelled"] as const;
export const alertStatusSchema = z.enum(ALERT_STATUSES);
export type AlertStatus = z.infer<typeof alertStatusSchema>;

/** How the alert email is doing, in words (Platform page). */
export const ALERT_STATUS_LABELS: Record<AlertStatus, string> = {
  pending: "Sending",
  sent: "Emailed",
  failed: "Retrying",
  dead_letter: "Not delivered",
  cancelled: "Not sent (resolved)",
};

/** Short codes only: never a message, name or text. */
export const DETAIL_CODE_PATTERN = /^[a-z0-9_.]{1,64}$/;
const correlationId = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
const isoDateTime = z.iso.datetime({ offset: true });

export const platformIncidentSchema = z.object({
  id: z.uuid(),
  /** Only for tenant-specific incidents (usage); the company's name is shown, never its people. */
  company: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  severity: incidentSeveritySchema,
  service: z.string(),
  eventType: z.string(),
  detailCode: z.string().nullable(),
  summary: z.string(),
  correlationId: z.string().nullable(),
  status: incidentStatusSchema,
  occurrenceCount: z.number().int().positive(),
  firstSeenAt: isoDateTime,
  lastSeenAt: isoDateTime,
  resolvedAt: isoDateTime.nullable(),
  resolutionNote: z.string().nullable(),
  alert: z
    .object({
      status: alertStatusSchema,
      attempts: z.number().int().nonnegative(),
      nextAttemptAt: isoDateTime.nullable(),
      error: z.string().nullable(),
    })
    .nullable(),
});
export type PlatformIncident = z.infer<typeof platformIncidentSchema>;

export const incidentListStatusSchema = z.enum(["open", "resolved", "all"]);
export type IncidentListStatus = z.infer<typeof incidentListStatusSchema>;

export const platformIncidentsResponseSchema = z.object({ incidents: z.array(platformIncidentSchema) });
export type PlatformIncidentsResponse = z.infer<typeof platformIncidentsResponseSchema>;

export const resolveIncidentRequestSchema = z
  .object({ note: z.string().trim().min(1, "Add a short note").max(300) })
  .strict();
export type ResolveIncidentRequest = z.infer<typeof resolveIncidentRequestSchema>;

/**
 * The exact body the notifier posts to n8n (spec §10.3). Strict: an unknown field fails the check, so a field
 * added by mistake on the database side is never sent. No names, emails, chat or document text, tokens or
 * stack traces can fit: free text is limited to the catalogue summary.
 */
export const incidentWebhookPayloadSchema = z
  .object({
    version: z.literal(1),
    incidentId: z.uuid(),
    shortId: z.string().regex(/^[0-9a-f]{8}$/),
    fingerprint: z.string().max(200),
    severity: incidentSeveritySchema,
    service: z.string().regex(/^[a-z_]{1,32}$/),
    eventType: incidentEventTypeSchema,
    detailCode: z.string().regex(DETAIL_CODE_PATTERN).nullable(),
    summary: z.string().min(1).max(200),
    companyId: z.uuid().nullable(),
    occurrenceCount: z.number().int().positive(),
    firstSeenAt: isoDateTime,
    lastSeenAt: isoDateTime,
    correlationId: correlationId.nullable(),
    followUp: z.boolean(),
    environment: z.enum(["development", "test", "staging", "production"]),
    dashboardUrl: z.url(),
    sentAt: isoDateTime,
  })
  .strict();
export type IncidentWebhookPayload = z.infer<typeof incidentWebhookPayloadSchema>;

/** Email subject n8n uses (spec §10.3), shared so the mock receiver and tests agree with the workflow. */
export function incidentEmailSubject(p: IncidentWebhookPayload): string {
  return `[OwenTech HR Intelligence][${p.severity.toUpperCase()}][${p.environment}] ${p.service} incident ${p.shortId}`;
}
