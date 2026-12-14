import { DETAIL_CODE_PATTERN, type IncidentEventType } from "@owentech/shared";
import type { Logger } from "../lib/logger";

/**
 * M8: reports a problem to app.record_incident (migration 0017). The database owns everything else: the
 * fingerprint, counting window, threshold, severity, wording and whether an alert is queued.
 *
 * Fire-and-forget: `record` never throws and never slows the caller's response much. If recording fails (for
 * example the database is the thing that is down), it logs once and pauses recording for a short while rather
 * than adding a failing query to every request.
 */
export interface IncidentReport {
  /** A short code such as "http_529" or "pg_42501". Anything else is dropped (never free text). */
  detailCode?: string | null;
  correlationId?: string | null;
  /** Only for tenant-specific event types; the database ignores it for the others. */
  companyId?: string | null;
}

export interface IncidentRecorder {
  record(eventType: IncidentEventType, report?: IncidentReport): Promise<void>;
}

export interface IncidentWriteStore {
  recordIncident(
    eventType: IncidentEventType,
    detailCode: string | null,
    correlationId: string | null,
    companyId: string | null,
  ): Promise<void>;
}

/** "TypeError" → "typeerror", "HTTP 529!" → "http_529". Returns null when nothing safe is left. */
export function toDetailCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return DETAIL_CODE_PATTERN.test(code) ? code : null;
}

/** A safe class for an unexpected error: its SQLSTATE ("pg_42501") or its constructor name. Never the message. */
export function errorClass(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown }; name?: unknown } | null;
  const sqlstate = [e?.code, e?.cause?.code].find((c) => typeof c === "string" && /^[0-9A-Z]{5}$/.test(c));
  if (typeof sqlstate === "string") return `pg_${sqlstate.toLowerCase()}`;
  return toDetailCode(e?.name) ?? "unknown";
}

const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createIncidentRecorder(deps: {
  store: IncidentWriteStore;
  logger: Logger;
  /** After a failed write, skip recording for this long (default 30 s). */
  pauseMs?: number;
  now?: () => number;
}): IncidentRecorder {
  const { store, logger, pauseMs = 30_000, now = Date.now } = deps;
  let pausedUntil = 0;

  return {
    async record(eventType, report = {}) {
      if (now() < pausedUntil) return;
      const detail = toDetailCode(report.detailCode ?? null);
      const correlation =
        report.correlationId && CORRELATION.test(report.correlationId) ? report.correlationId : null;
      const company = report.companyId && UUID.test(report.companyId) ? report.companyId : null;
      try {
        await store.recordIncident(eventType, detail, correlation, company);
      } catch (err) {
        pausedUntil = now() + pauseMs;
        // Log the event type and a safe error class only.
        logger.error({ eventType, errorClass: errorClass(err) }, "could not record an incident");
      }
    },
  };
}

/** For tests and tools that don't report incidents. */
export const noIncidents: IncidentRecorder = { record: async () => undefined };
