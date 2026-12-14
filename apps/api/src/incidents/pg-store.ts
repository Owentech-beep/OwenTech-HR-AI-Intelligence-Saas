import { sql, type SQL } from "drizzle-orm";
import type { AlertStatus, IncidentEventType, IncidentSeverity, IncidentStatus } from "@owentech/shared";
import type { Database, Executor } from "../db/client";
import { withPublic, withUser, withWorker } from "../db/scoped";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import type { UserContext } from "../tenancy/types";
import type { ClaimedAlert, OutboxStore } from "./notifier";
import type { IncidentWriteStore } from "./recorder";
import type { IncidentRecord, PlatformIncidentScope, PlatformIncidentStore } from "./types";

/**
 * Postgres stores for M8 (migration 0017, policy 0007). Nothing here touches the incident tables directly:
 * app_api and app_worker only hold EXECUTE on the functions, which validate input and check platform admin.
 */

export function mapIncidentDbError(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (code === "OTIN1") return new AppError("VALIDATION_FAILED", "Those incident details aren't valid.");
  return mapDbError(err);
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapIncidentDbError(err);
  }
}

async function rows<T>(tx: Executor, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

const date = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const dateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : date(v));

/** Writes incidents as app_api (no user or company: incidents aren't tenant data) or app_worker. */
export class PgIncidentWriteStore implements IncidentWriteStore {
  constructor(
    private readonly database: Database,
    private readonly as: "api" | "worker",
  ) {}

  async recordIncident(
    eventType: IncidentEventType,
    detailCode: string | null,
    correlationId: string | null,
    companyId: string | null,
  ): Promise<void> {
    const q = sql`select app.record_incident(${eventType}, ${detailCode}, ${correlationId}, ${companyId}::uuid)`;
    if (this.as === "api") await withPublic(this.database, (tx) => tx.execute(q));
    else await withWorker(this.database, null, (tx) => tx.execute(q));
  }
}

/** The notifier's outbox access, as app_worker with no company. */
export class PgOutboxStore implements OutboxStore {
  constructor(private readonly database: Database) {}

  claim(workerId: string, leaseSeconds: number): Promise<ClaimedAlert | null> {
    return withWorker(this.database, null, async (tx) => {
      const r = (
        await rows<{
          id: string;
          incident_id: string;
          payload_json: unknown;
          attempt_count: number;
          max_attempts: number;
        }>(tx, sql`select * from app.claim_outbox(${workerId}, ${leaseSeconds})`)
      )[0];
      if (!r) return null;
      return {
        id: r.id,
        incidentId: r.incident_id,
        payload: typeof r.payload_json === "string" ? JSON.parse(r.payload_json) : r.payload_json,
        attempt: Number(r.attempt_count),
        maxAttempts: Number(r.max_attempts),
      };
    });
  }

  finish(id: string, ok: boolean, errorCode: string | null): Promise<string> {
    return withWorker(this.database, null, async (tx) => {
      const r = (
        await rows<{ status: string }>(
          tx,
          sql`select app.finish_outbox(${id}::uuid, ${ok}, ${errorCode}) as status`,
        )
      )[0];
      return r?.status ?? "missing";
    });
  }
}

export class PgPlatformIncidentStore implements PlatformIncidentStore {
  constructor(private readonly database: Database) {}

  asPlatform<T>(user: UserContext, fn: (scope: PlatformIncidentScope) => Promise<T>): Promise<T> {
    return guard(withUser(this.database, user, (tx) => fn(platformScope(tx))));
  }
}

function platformScope(tx: Executor): PlatformIncidentScope {
  return {
    async list(status) {
      const r = await rows<Record<string, unknown>>(
        tx,
        sql`select * from app.platform_list_incidents(${status})`,
      );
      return r.map((x): IncidentRecord => ({
        id: String(x.id),
        companyId: (x.company_id as string | null) ?? null,
        companyName: (x.company_name as string | null) ?? null,
        severity: x.severity as IncidentSeverity,
        service: String(x.service),
        eventType: String(x.event_type),
        detailCode: (x.detail_code as string | null) ?? null,
        summary: String(x.safe_summary),
        correlationId: (x.correlation_id as string | null) ?? null,
        status: x.status as IncidentStatus,
        occurrenceCount: Number(x.occurrence_count),
        firstSeenAt: date(x.first_seen_at),
        lastSeenAt: date(x.last_seen_at),
        resolvedAt: dateOrNull(x.resolved_at),
        resolutionNote: (x.resolution_note as string | null) ?? null,
        alert: x.alert_status
          ? {
              status: x.alert_status as AlertStatus,
              attempts: Number(x.alert_attempts ?? 0),
              nextAttemptAt: dateOrNull(x.alert_next_at),
              error: (x.alert_error as string | null) ?? null,
            }
          : null,
      }));
    },
    async resolve(id, note, requestId) {
      await tx.execute(sql`select app.platform_resolve_incident(${id}::uuid, ${note}, ${requestId})`);
    },
    async retryAlert(id, requestId) {
      await tx.execute(sql`select app.platform_retry_alert(${id}::uuid, ${requestId})`);
    },
  };
}
