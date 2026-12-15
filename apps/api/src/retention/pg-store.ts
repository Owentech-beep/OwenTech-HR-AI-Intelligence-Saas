import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { withWorker } from "../db/scoped";
import type { PurgedCompany, RetentionStore } from "./retention";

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
