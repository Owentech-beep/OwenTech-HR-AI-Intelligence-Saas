import type { AlertStatus, IncidentListStatus, IncidentSeverity, IncidentStatus } from "@owentech/shared";
import type { UserContext } from "../tenancy/types";

export interface IncidentRecord {
  id: string;
  companyId: string | null;
  companyName: string | null;
  severity: IncidentSeverity;
  service: string;
  eventType: string;
  detailCode: string | null;
  summary: string;
  correlationId: string | null;
  status: IncidentStatus;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  resolutionNote: string | null;
  alert: { status: AlertStatus; attempts: number; nextAttemptAt: Date | null; error: string | null } | null;
}

/** Platform-admin incident functions (each checks platform admin inside the database too). */
export interface PlatformIncidentScope {
  list(status: IncidentListStatus): Promise<IncidentRecord[]>;
  resolve(id: string, note: string, requestId: string): Promise<void>;
  retryAlert(id: string, requestId: string): Promise<void>;
}

export interface PlatformIncidentStore {
  asPlatform<T>(user: UserContext, fn: (scope: PlatformIncidentScope) => Promise<T>): Promise<T>;
}
