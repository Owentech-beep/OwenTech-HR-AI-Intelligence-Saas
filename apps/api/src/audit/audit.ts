/**
 * Audit events (M2 plan §4 "Audit"). metadata_json passes a per-action allowlist: unknown keys are dropped,
 * values are limited to short primitives, and anything that looks like an email address or a token is
 * dropped even under an allowed key. Rows are append-only in the database.
 */

export const AUDIT_METADATA_ALLOWLIST = {
  "company.created": ["slug"],
  "company.updated": ["fields"],
  "company.suspended": ["fromStatus", "reason"],
  "company.reactivated": ["fromStatus", "reason"],
  "invitation.created": ["role", "byPlatformAdmin"],
  "invitation.resent": ["role"],
  "invitation.accepted": ["invitationId", "role", "outcome"],
  "invitation.revoked": ["role"],
  "membership.role_changed": ["fromRole", "toRole"],
  "membership.deactivated": ["role"],
  "membership.reactivated": ["role"],
  "security.tenant_mismatch": ["source", "attemptedCompanyId"],
  "security.platform_access_denied": ["route"],
  "platform.companies_listed": [],
  // M3 knowledge base: ids, versions, types and failure codes only — never titles, file names or text.
  "document.upload_created": ["version", "category", "mimeType", "fileSizeBytes"],
  "document.version_created": ["version", "replacedUploadId"],
  "document.ingest_requested": ["version"],
  "document.updated": ["fields"],
  "document.archived": ["versions"],
  "document.activated": [
    "version",
    "chunkCount",
    "pageCount",
    "supersededDocumentId",
    "embeddingModel",
    "embeddingUsage",
  ],
  // M4: chunks of an active document (re-)embedded in place (backfill / model change).
  "document.embedded": ["version", "chunkCount", "embeddingModel", "embeddingUsage"],
  "document.ingest_failed": ["version", "failureCode", "attempts"],
  // M6 HR requests: numbers, codes and ids only — never subjects, descriptions or comment text.
  "hr_request.created": ["number", "category", "source"],
  "hr_request.updated": ["number", "fields", "fromStatus", "toStatus", "assignedToUserId"],
  "hr_request.commented": ["number", "fromHr", "fromStatus", "toStatus"],
} as const satisfies Record<string, readonly string[]>;

export type AuditAction = keyof typeof AUDIT_METADATA_ALLOWLIST;

export interface AuditEventInput {
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  requestId?: string | null;
}

const MAX_STRING = 200;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const TOKEN_LIKE =
  /(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})|(^(sk|pk|sb)_[A-Za-z0-9_-]{16,})|(^[A-Fa-f0-9]{40,}$)/;

function safeScalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    if (EMAIL_LIKE.test(value) || TOKEN_LIKE.test(value)) return undefined;
    return value.slice(0, MAX_STRING);
  }
  return undefined;
}

/** Returns only allowlisted keys for `action`, with safe values. Never throws. */
export function sanitizeAuditMetadata(
  action: AuditAction,
  metadata: Record<string, unknown> | undefined,
): Record<string, string | number | boolean | string[]> {
  const allowed: readonly string[] = AUDIT_METADATA_ALLOWLIST[action] ?? [];
  const out: Record<string, string | number | boolean | string[]> = {};
  if (!metadata) return out;
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(metadata, key)) continue;
    const value = metadata[key];
    if (Array.isArray(value)) {
      const items = value
        .slice(0, 20)
        .map(safeScalar)
        .filter((v): v is string => typeof v === "string");
      out[key] = items;
      continue;
    }
    const safe = safeScalar(value);
    if (safe !== undefined) out[key] = safe;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Normalises an event for storage (sanitised metadata, uuid-only target ids, bounded request id). */
export function prepareAuditEvent(event: AuditEventInput) {
  return {
    action: event.action,
    targetType: event.targetType ? event.targetType.slice(0, 64) : null,
    targetId: event.targetId && UUID.test(event.targetId) ? event.targetId : null,
    metadataJson: sanitizeAuditMetadata(event.action, event.metadata),
    requestId: event.requestId ? event.requestId.slice(0, 64) : null,
  };
}
