import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { withWorker } from "../db/scoped";
import type { PurgedCompany, RetentionStore } from "./retention";
import type { RecordsRetentionStore } from "./records";

/** Conversation retention as app_worker (migration 0018, policy 0008): the function is its only access. */
export class PgRetentionStore implements RetentionStore {
  constructor(private readonly database: Database) {}

  purgeExpired(retentionMonths: number, batchSize: number): Promise<PurgedCompany[]> {
    return withWorker(this.database, null, async (tx) => {
      const rows = (await tx.execute(
        sql`select * from app.purge_expired_conversations(${retentionMonths}::integer, ${batchSize}::integer)`,
      )) as unknown as { company_id: string; conversations: number; messages: number }[];
      return rows.map((r) => ({
        companyId: r.company_id,
        conversations: Number(r.conversations),
        messages: Number(r.messages),
      }));
    });
  }
}

/** Records retention as app_worker (migration 0021, policy 0010): the functions are its only access. */
export class PgRecordsRetentionStore implements RecordsRetentionStore {
  constructor(private readonly database: Database) {}

  purgeExpiredRequests(months: number, batchSize: number): Promise<{ requests: number; comments: number }> {
    return withWorker(this.database, null, async (tx) => {
      const rows = (await tx.execute(
        sql`select * from app.purge_expired_hr_requests(${months}::integer, ${batchSize}::integer)`,
      )) as unknown as { requests: number; comments: number }[];
      return rows.reduce(
        (sum, r) => ({
          requests: sum.requests + Number(r.requests),
          comments: sum.comments + Number(r.comments),
        }),
        { requests: 0, comments: 0 },
      );
    });
  }

  purgeExpiredAuditEvents(months: number, batchSize: number): Promise<{ events: number }> {
    return withWorker(this.database, null, async (tx) => {
      const rows = (await tx.execute(
        sql`select * from app.purge_expired_audit_events(${months}::integer, ${batchSize}::integer)`,
      )) as unknown as { events: number }[];
      return { events: rows.reduce((sum, r) => sum + Number(r.events), 0) };
    });
  }
}
