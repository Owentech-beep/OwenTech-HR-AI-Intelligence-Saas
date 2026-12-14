import type { IncidentListStatus, PlatformIncident, ResolveIncidentRequest } from "@owentech/shared";
import { AppError } from "../lib/app-error";
import { countSaIdNumbers } from "../knowledge/ingestion/sensitive";
import type { UserContext } from "../tenancy/types";
import type { IncidentRecord, PlatformIncidentStore } from "./types";

/** M8 Platform page: list incidents, resolve them with a note, and re-send undelivered alerts. */
export function createIncidentService({ store }: { store: PlatformIncidentStore }) {
  return {
    async list(user: UserContext, status: IncidentListStatus): Promise<PlatformIncident[]> {
      const records = await store.asPlatform(user, (s) => s.list(status));
      return records.map(toResponse);
    },

    async resolve(
      user: UserContext,
      id: string,
      body: ResolveIncidentRequest,
      requestId: string,
    ): Promise<void> {
      // The note is kept for OwenTech only, but it is still not a place for personal data.
      if (countSaIdNumbers(body.note) > 0) {
        throw new AppError("VALIDATION_FAILED", "Please remove the ID number from the note.");
      }
      await store.asPlatform(user, (s) => s.resolve(id, body.note, requestId));
    },

    async retryAlert(user: UserContext, id: string, requestId: string): Promise<void> {
      await store.asPlatform(user, (s) => s.retryAlert(id, requestId));
    },
  };
}

export type IncidentService = ReturnType<typeof createIncidentService>;

export function toResponse(r: IncidentRecord): PlatformIncident {
  return {
    id: r.id,
    company: r.companyId ? { id: r.companyId, name: r.companyName ?? "Unknown company" } : null,
    severity: r.severity,
    service: r.service,
    eventType: r.eventType,
    detailCode: r.detailCode,
    summary: r.summary,
    correlationId: r.correlationId,
    status: r.status,
    occurrenceCount: r.occurrenceCount,
    firstSeenAt: r.firstSeenAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    resolutionNote: r.resolutionNote,
    alert: r.alert
      ? {
          status: r.alert.status,
          attempts: r.alert.attempts,
          nextAttemptAt: r.alert.nextAttemptAt?.toISOString() ?? null,
          error: r.alert.error,
        }
      : null,
  };
}
