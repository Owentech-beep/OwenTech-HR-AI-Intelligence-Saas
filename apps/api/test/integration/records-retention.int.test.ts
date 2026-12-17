import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgRecordsRetentionStore, PgRetentionStore } from "../../src/retention/pg-store";

/**
 * M10 records retention on Postgres (migration 0021, policy 0010), rolled back.
 *
 * Seeds HR requests and audit events of different ages in two companies, then runs the worker functions as
 * app_worker:
 *   - requests closed 37 months ago go, with their comments, in both companies; 35 months ago they stay;
 *   - requests that aren't closed stay, however old;
 *   - a deleted request's conversation is released, and the M9 conversation retention removes it;
 *   - audit events older than 36 months go (company and platform-wide); younger ones stay;
 *   - the audit trigger itself refuses any delete outside the purge, and any row under 36 months, and every update;
 *   - only app_worker may call the functions, and the months are range-checked (36..120).
 *
 * The functions scan every company in the database. The whole run is rolled back, and the assertions only look at
 * the rows seeded here (the dev database has nothing older than a few weeks).
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M10 records retention on Postgres (rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  const req = { oldA: "", oldB: "", recentA: "", openOldA: "", linkedA: "" };
  const audit = { oldA: randomUUID(), oldPlatform: randomUUID(), recentA: randomUUID() };
  const conversationA = randomUUID();
  let requestsPurged: { requests: number; comments: number };
  let auditPurged: { events: number };

  /** An employee-portal request; optionally commented, then (with the guard off) back-dated and/or closed. */
  async function request(
    companyId: string,
    userId: string,
    opts: { closedMonthsAgo?: number; createdMonthsAgo?: number; comments?: number; conversationId?: string },
  ) {
    const [r] = await db.conn<{ id: string }[]>`insert into public.hr_requests
      (company_id, requester_user_id, subject, description, category, source, conversation_id)
      values (${companyId}, ${userId}, 'IT records retention', 'Synthetic.', 'leave', 'employee_portal',
              ${opts.conversationId ?? null}) returning id`;
    for (let i = 0; i < (opts.comments ?? 0); i += 1) {
      await db.conn`insert into public.hr_request_comments (company_id, request_id, author_user_id, body)
        values (${companyId}, ${r!.id}, ${userId}, 'Synthetic comment.')`;
    }
    // The guard sets closed_at to now() and keeps created_at fixed; tests need the past.
    await db.conn`alter table public.hr_requests disable trigger hr_requests_guard`;
    if (opts.createdMonthsAgo !== undefined) {
      await db.conn`update public.hr_requests
        set created_at = now() - make_interval(months => ${opts.createdMonthsAgo}) where id = ${r!.id}`;
    }
    if (opts.closedMonthsAgo !== undefined) {
      await db.conn`update public.hr_requests
        set status = 'closed', closed_at = now() - make_interval(months => ${opts.closedMonthsAgo})
        where id = ${r!.id}`;
    }
    await db.conn`alter table public.hr_requests enable trigger hr_requests_guard`;
    return r!.id;
  }

  async function auditRow(id: string, companyId: string | null, monthsAgo: number) {
    await db.conn`insert into public.audit_events (id, company_id, action, metadata_json, created_at)
      values (${id}, ${companyId}, 'test.records_retention', '{}', now() - make_interval(months => ${monthsAgo}))`;
  }

  const count = async (table: string, column: string, id: string) => {
    const [r] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from ${db.conn(`public.${table}`)} where ${db.conn(column)} = ${id}`;
    return r!.n;
  };

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    const a = s.coA.id;
    const b = s.coB.id;
    const emp = s.users.aEmployee.id;

    req.oldA = await request(a, emp, { closedMonthsAgo: 37, createdMonthsAgo: 40, comments: 2 });
    req.oldB = await request(b, s.users.bAdmin.id, {
      closedMonthsAgo: 37,
      createdMonthsAgo: 38,
      comments: 1,
    });
    req.recentA = await request(a, emp, { closedMonthsAgo: 35, createdMonthsAgo: 36, comments: 1 });
    req.openOldA = await request(a, emp, { createdMonthsAgo: 60, comments: 1 });

    // A request linked to a conversation last used 40 months ago.
    await db.conn`insert into public.conversations (id, company_id, user_id, title, last_message_at, created_at)
      values (${conversationA}, ${a}, ${emp}, 'IT records retention', now() - interval '40 months',
              now() - interval '40 months')`;
    req.linkedA = await request(a, emp, {
      closedMonthsAgo: 39,
      createdMonthsAgo: 40,
      conversationId: conversationA,
    });

    await auditRow(audit.oldA, a, 37);
    await auditRow(audit.oldPlatform, null, 40);
    await auditRow(audit.recentA, a, 35);

    const store = new PgRecordsRetentionStore(db.database);
    requestsPurged = await store.purgeExpiredRequests(36, 1000);
    auditPurged = await store.purgeExpiredAuditEvents(36, 5000);
  }, 300_000);

  afterAll(async () => {
    await db?.rollback();
  });

  it("deletes requests closed more than 36 months ago, with their comments, in every company", async () => {
    for (const id of [req.oldA, req.oldB, req.linkedA]) {
      expect(await count("hr_requests", "id", id), id).toBe(0);
      expect(await count("hr_request_comments", "request_id", id), id).toBe(0);
    }
    expect(requestsPurged.requests).toBeGreaterThanOrEqual(3);
    expect(requestsPurged.comments).toBeGreaterThanOrEqual(3);
  });

  it("keeps requests closed 35 months ago, and requests that aren't closed however old", async () => {
    for (const id of [req.recentA, req.openOldA]) {
      expect(await count("hr_requests", "id", id), id).toBe(1);
      expect(await count("hr_request_comments", "request_id", id), id).toBe(1);
    }
  });

  it("writes one count-only audit row per company for the requests", async () => {
    const rows = await db.conn<
      { company_id: string; actor_user_id: string | null; metadata_json: unknown }[]
    >`
      select company_id, actor_user_id, metadata_json from public.audit_events
      where action = 'requests.expired' and company_id in (${s.coA.id}, ${s.coB.id})`;
    const byCompany = Object.fromEntries(rows.map((r) => [r.company_id, r]));
    expect(rows).toHaveLength(2);
    expect(byCompany[s.coA.id]!.metadata_json).toEqual({ requests: 2, comments: 2, retentionMonths: 36 });
    expect(byCompany[s.coB.id]!.metadata_json).toEqual({ requests: 1, comments: 1, retentionMonths: 36 });
    for (const r of rows) expect(r.actor_user_id).toBeNull();
  });

  it("releases a deleted request's conversation, and the M9 conversation retention then removes it", async () => {
    expect(await count("conversations", "id", conversationA)).toBe(1);
    await new PgRetentionStore(db.database).purgeExpired(12, 1000);
    expect(await count("conversations", "id", conversationA)).toBe(0);
  });

  it("deletes audit events older than 36 months (company and platform-wide) and keeps younger ones", async () => {
    expect(await count("audit_events", "id", audit.oldA)).toBe(0);
    expect(await count("audit_events", "id", audit.oldPlatform)).toBe(0);
    expect(await count("audit_events", "id", audit.recentA)).toBe(1);
    expect(auditPurged.events).toBeGreaterThanOrEqual(2);
    const [aRow] = await db.conn<{ metadata_json: unknown }[]>`
      select metadata_json from public.audit_events where action = 'audit.events_expired' and company_id = ${s.coA.id}`;
    expect(aRow!.metadata_json).toEqual({ events: 1, retentionMonths: 36 });
    const [platform] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.audit_events where action = 'audit.events_expired' and company_id is null`;
    expect(platform!.n).toBeGreaterThanOrEqual(1);
  });

  it("the audit trigger refuses deletes outside the purge, rows under 36 months, and every update", async () => {
    const old = randomUUID();
    const young = randomUUID();
    await auditRow(old, s.coA.id, 50);
    await auditRow(young, s.coA.id, 35);
    // Without the purge's flag, even the table owner can't delete an old row.
    expect(await db.attempt(() => db.conn`delete from public.audit_events where id = ${old}`)).toEqual({
      ok: false,
      code: "P0001",
    });
    // With the flag set by hand, a row under 36 months is still refused.
    const flagged = await db.attempt(async () => {
      await db.conn`select set_config('app.audit_purge', 'on', true)`;
      return db.conn`delete from public.audit_events where id = ${young}`;
    });
    expect(flagged).toEqual({ ok: false, code: "P0001" });
    const update = await db.attempt(async () => {
      await db.conn`select set_config('app.audit_purge', 'on', true)`;
      return db.conn`update public.audit_events set metadata_json = '{"x":1}' where id = ${old}`;
    });
    expect(update).toEqual({ ok: false, code: "P0001" });
    // The API role has no delete privilege at all, flag or not.
    const asApi = await db.attempt(async () => {
      await db.asApi(s.coA.id, s.users.aAdmin.id);
      await db.conn`select set_config('app.audit_purge', 'on', true)`;
      return db.conn`delete from public.audit_events where id = ${old}`;
    });
    expect(asApi).toEqual({ ok: false, code: "42501" });
    // The flag doesn't outlive the purge function's own work.
    const [flag] = await db.conn<
      { v: string | null }[]
    >`select current_setting('app.audit_purge', true) as v`;
    expect(flag!.v === null || flag!.v === "" || flag!.v === "off").toBe(true);
  });

  it("refuses retention months outside 36..120", async () => {
    for (const fn of ["purge_expired_hr_requests", "purge_expired_audit_events"]) {
      for (const months of [35, 12, 0, 121]) {
        const res = await db.attempt(async () => {
          await db.conn`set local role app_worker`;
          return db.conn`select * from ${db.conn(`app.${fn}`)}(${months}::integer, 10)`;
        });
        expect(res, `${fn} ${months}`).toEqual({ ok: false, code: "22023" });
      }
    }
  });

  it("only app_worker may run them: not the API role, not Supabase's browser roles", async () => {
    for (const fn of ["purge_expired_hr_requests", "purge_expired_audit_events"]) {
      const asApi = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return db.conn`select * from ${db.conn(`app.${fn}`)}(36, 10)`;
      });
      expect(asApi, fn).toEqual({ ok: false, code: "42501" });
      for (const role of ["anon", "authenticated", "app_api"]) {
        const [r] = await db.conn<{ ok: boolean }[]>`
          select has_function_privilege(${role}, ${`app.${fn}(integer, integer)`}, 'execute') as ok`;
        expect(r!.ok, `${fn} ${role}`).toBe(false);
      }
      const [w] = await db.conn<{ ok: boolean }[]>`
        select has_function_privilege('app_worker', ${`app.${fn}(integer, integer)`}, 'execute') as ok`;
      expect(w!.ok, fn).toBe(true);
    }
  });

  it("a second run finds nothing more for these rows", async () => {
    const store = new PgRecordsRetentionStore(db.database);
    await store.purgeExpiredRequests(36, 1000);
    expect(await count("hr_requests", "id", req.recentA)).toBe(1);
    expect(await count("audit_events", "id", audit.recentA)).toBe(1);
  });
});
