import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { incidentWebhookPayloadSchema } from "@owentech/shared";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgIncidentWriteStore, PgOutboxStore, PgPlatformIncidentStore } from "../../src/incidents/pg-store";
import { buildWebhookPayload } from "../../src/incidents/payload";
import { PgUsageStore } from "../../src/usage/pg-store";
import type { UserContext } from "../../src/tenancy/types";

/**
 * M8 database rules in Postgres (dev project, one transaction, rolled back): migration 0017 + policy 0007.
 *   - no API or worker role can read or change incidents, the catalogue or the outbox directly;
 *   - record_incident rejects unknown event types and free text, and keeps a company id only where needed;
 *   - repeats update one incident; an alert is queued only at the threshold, once, in the same transaction;
 *   - the counting window, hourly follow-ups and reopening after "resolved";
 *   - the outbox lease, retry backoff and dead-letter; the stored payload passes the notifier's allowlist;
 *   - platform functions need a platform admin, are audited, and resolve cancels a waiting alert;
 *   - M7's usage hook reports 100% and the 20% cost guardrail once per company per month.
 * Inside one transaction now() doesn't move, so the tests move timestamps back instead of waiting. Any open
 * incidents already in the dev database are closed first, inside the same transaction (rolled back).
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M8 incidents and alert outbox on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let api: PgIncidentWriteStore;
  let worker: PgIncidentWriteStore;
  let outbox: PgOutboxStore;
  let platform: PgPlatformIncidentStore;
  let owner: UserContext;

  const incidentsFor = (eventType: string) => db.conn<
    {
      id: string;
      status: string;
      occurrence_count: number;
      window_count: number;
      company_id: string | null;
      detail_code: string | null;
      correlation_id: string | null;
    }[]
  >`select id, status, occurrence_count, window_count, company_id, detail_code, correlation_id
      from public.system_incidents where event_type = ${eventType} order by created_at`;

  const outboxFor = (incidentId: string) => db.conn<
    {
      id: string;
      status: string;
      attempt_count: number;
      payload_json: Record<string, unknown>;
      last_error_safe: string | null;
    }[]
  >`select id, status, attempt_count, payload_json, last_error_safe
      from public.notification_outbox where incident_id = ${incidentId} order by created_at`;

  const pg42501 = async () =>
    (await incidentsFor("api.unhandled_error")).find((r) => r.detail_code === "pg_42501")!;

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    // Start from a clean slate inside this (rolled-back) transaction.
    await db.conn`update public.system_incidents set status = 'resolved' where status <> 'resolved'`;
    await db.conn`update public.notification_outbox set status = 'cancelled' where status in ('pending', 'failed')`;
    api = new PgIncidentWriteStore(db.database, "api");
    worker = new PgIncidentWriteStore(db.database, "worker");
    outbox = new PgOutboxStore(db.database);
    platform = new PgPlatformIncidentStore(db.database);
    owner = { userId: s.users.platformOwner.id };
  });

  afterAll(async () => {
    await db?.rollback();
  });

  it("keeps the incident tables out of reach of the API and worker roles", async () => {
    for (const role of ["app_api", "app_worker"]) {
      for (const table of ["system_incidents", "notification_outbox", "incident_event_types"]) {
        const r = await db.attempt(async () => {
          await db.conn.unsafe(`set local role ${role}`);
          return db.conn.unsafe(`select count(*) from public.${table}`);
        });
        expect(r, `${role} → ${table}`).toMatchObject({ ok: false, code: "42501" });
      }
    }
    const claim = await db.attempt(async () => {
      await db.asApi(null, null);
      return db.conn`select * from app.claim_outbox('x', 30)`;
    });
    expect(claim).toMatchObject({ ok: false, code: "42501" });
    const tenantAdmin = await db.attempt(async () => {
      await db.asApi(s.coA.id, s.users.aAdmin.id);
      return db.conn`select * from app.platform_list_incidents('open')`;
    });
    expect(tenantAdmin).toMatchObject({ ok: false, code: "OTPA1" });
  });

  it("rejects unknown event types, free-text details and a tenant event without a company", async () => {
    const sqlState = (e: unknown) =>
      (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    for (const [type, detail] of [
      ["made.up", null],
      ["api.unhandled_error", "Permission denied for thandi@example.test"],
      ["usage.cost_guardrail", "month_2026_12"], // needs a company
    ] as const) {
      const err = await api.recordIncident(type as never, detail, null, null).then(
        () => null,
        (e: unknown) => e,
      );
      expect(sqlState(err), type).toBe("OTIN1");
    }
  });

  it("counts repeats as one incident and queues exactly one alert at the threshold", async () => {
    for (let i = 0; i < 4; i++) await api.recordIncident("api.unhandled_error", "pg_42501", `req-${i}`, null);
    let [inc] = await incidentsFor("api.unhandled_error");
    expect(inc).toMatchObject({
      occurrence_count: 4,
      window_count: 4,
      status: "new",
      correlation_id: "req-3",
    });
    expect(await outboxFor(inc!.id)).toEqual([]);

    await api.recordIncident("api.unhandled_error", "pg_42501", "not a valid id!", s.coA.id);
    [inc] = await incidentsFor("api.unhandled_error");
    // The 5th reaches the threshold (5 in 5 minutes). A malformed correlation id is dropped, and this
    // event type never keeps a company id.
    expect(inc).toMatchObject({
      occurrence_count: 5,
      status: "notifying",
      correlation_id: "req-3",
      company_id: null,
    });
    const [alert] = await outboxFor(inc!.id);
    expect(alert).toMatchObject({ status: "pending", attempt_count: 0 });

    // More repeats only raise the count. (Kept to 5: each call is several round trips to the remote dev
    // database, and a long loop ran past the 2-minute test timeout on a slow connection.)
    for (let i = 0; i < 5; i++) await api.recordIncident("api.unhandled_error", "pg_42501", null, null);
    expect(await incidentsFor("api.unhandled_error")).toHaveLength(1);
    expect(await outboxFor(inc!.id)).toHaveLength(1);
    expect((await incidentsFor("api.unhandled_error"))[0]!.occurrence_count).toBe(10);

    // A different code is a different problem.
    await api.recordIncident("api.unhandled_error", "typeerror", null, null);
    expect(await incidentsFor("api.unhandled_error")).toHaveLength(2);
  });

  it("stores an allowlisted payload that passes the notifier's strict check", async () => {
    const inc = await pg42501();
    const [alert] = await outboxFor(inc!.id);
    expect(Object.keys(alert!.payload_json).sort()).toEqual(
      [
        "companyId",
        "correlationId",
        "detailCode",
        "eventType",
        "fingerprint",
        "firstSeenAt",
        "followUp",
        "incidentId",
        "lastSeenAt",
        "occurrenceCount",
        "service",
        "severity",
        "shortId",
        "summary",
      ].sort(),
    );
    const body = buildWebhookPayload(alert!.payload_json, {
      environment: "test",
      appUrl: "http://localhost:5173",
      sentAt: new Date(),
    });
    expect(incidentWebhookPayloadSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      severity: "error",
      service: "api",
      detailCode: "pg_42501",
      followUp: false,
    });
  });

  it("starts a new counting window after it lapses, and sends at most one follow-up an hour", async () => {
    const inc = await pg42501();
    await db.conn`update public.system_incidents set window_started_at = window_started_at - interval '301 seconds'
                   where id = ${inc!.id}`;
    await api.recordIncident("api.unhandled_error", "pg_42501", null, null);
    expect((await pg42501()).window_count).toBe(1);

    // Deliver the first alert, then pretend an hour has passed and the problem is still going (5 in window).
    const claimed = await outbox.claim("it-worker", 30);
    expect(claimed?.incidentId).toBe(inc!.id);
    expect(await outbox.finish(claimed!.id, true, null)).toBe("sent");
    expect((await pg42501()).status).toBe("notified");
    for (let i = 0; i < 4; i++) await api.recordIncident("api.unhandled_error", "pg_42501", null, null);
    expect(await outboxFor(inc!.id)).toHaveLength(1); // within the hour: no follow-up yet
    await db.conn`update public.system_incidents set last_alerted_at = last_alerted_at - interval '3601 seconds'
                   where id = ${inc!.id}`;
    await api.recordIncident("api.unhandled_error", "pg_42501", null, null);
    const alerts = await outboxFor(inc!.id);
    expect(alerts).toHaveLength(2);
    expect(alerts.map((a) => a.payload_json.followUp).sort()).toEqual([false, true]);
    expect(alerts.find((a) => a.payload_json.followUp)!.status).toBe("pending");
    // Out of the way of the next test's claims (rolled back anyway).
    await db.conn`update public.notification_outbox set status = 'cancelled' where status = 'pending'`;
  });

  it("leases an alert, retries with backoff, and dead-letters after the last attempt", async () => {
    await worker.recordIncident("email.delivery_dead", null, "job-1", null); // threshold 1, from the worker
    const [inc] = await incidentsFor("email.delivery_dead");
    const claimed = await outbox.claim("it-worker", 30);
    expect(claimed).toMatchObject({ incidentId: inc!.id, attempt: 1, maxAttempts: 8 });
    expect(await outbox.claim("it-worker-2", 30)).toBeNull(); // leased: nobody else gets it

    expect(await outbox.finish(claimed!.id, false, "http_502")).toBe("failed");
    const [row] = await db.conn<{ status: string; delay: number; error: string }[]>`
      select status, extract(epoch from (next_attempt_at - now()))::integer as delay, last_error_safe as error
        from public.notification_outbox where id = ${claimed!.id}`;
    expect(row).toEqual({ status: "failed", delay: 120, error: "http_502" });
    expect((await incidentsFor("email.delivery_dead"))[0]!.status).toBe("retrying");
    expect(await outbox.claim("it-worker", 30)).toBeNull(); // not due yet

    // Jump to the last attempt.
    await db.conn`update public.notification_outbox set attempt_count = 7, next_attempt_at = now() - interval '1 second'
                   where id = ${claimed!.id}`;
    const last = await outbox.claim("it-worker", 30);
    expect(last).toMatchObject({ id: claimed!.id, attempt: 8 });
    expect(await outbox.finish(last!.id, false, "Free text with a secret")).toBe("dead_letter");
    const [dead] = await outboxFor(inc!.id);
    expect(dead).toMatchObject({ status: "dead_letter", last_error_safe: "unknown" }); // never free text
    expect((await incidentsFor("email.delivery_dead"))[0]!.status).toBe("dead_letter");
  });

  it("lets platform admins list, re-send and resolve, with audit entries and no note in the audit", async () => {
    const [inc] = await incidentsFor("email.delivery_dead");
    const open = await platform.asPlatform(owner, (p) => p.list("open"));
    const mine = open.find((i) => i.id === inc!.id);
    expect(mine).toMatchObject({ status: "dead_letter", alert: { status: "dead_letter", attempts: 8 } });

    await platform.asPlatform(owner, (p) => p.retryAlert(inc!.id, "req-retry"));
    expect((await outboxFor(inc!.id))[0]).toMatchObject({ status: "pending", attempt_count: 0 });

    await platform.asPlatform(owner, (p) => p.resolve(inc!.id, "Resend outage over", "req-resolve"));
    expect((await incidentsFor("email.delivery_dead"))[0]).toMatchObject({ status: "resolved" });
    expect((await outboxFor(inc!.id))[0]!.status).toBe("cancelled"); // no alert about a closed problem

    const audit = await db.conn<
      { action: string; metadata_json: Record<string, unknown>; actor_user_id: string }[]
    >`
      select action, metadata_json, actor_user_id from public.audit_events
       where target_id = ${inc!.id} order by created_at`;
    expect(audit.map((a) => a.action)).toEqual(["incident.alert_retried", "incident.resolved"]);
    expect(JSON.stringify(audit)).not.toContain("Resend outage");
    expect(audit[1]!.actor_user_id).toBe(s.users.platformOwner.id);

    await expect(platform.asPlatform(owner, (p) => p.resolve(inc!.id, "again", "r"))).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
    });
    await expect(
      platform.asPlatform({ userId: s.users.aAdmin.id }, (p) => p.list("open")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // The same problem after "resolved" opens a new incident and alerts again.
    await worker.recordIncident("email.delivery_dead", null, null, null);
    const all = await incidentsFor("email.delivery_dead");
    expect(all).toHaveLength(2);
    expect(all[1]!.status).toBe("notifying");
  });

  it("keeps the company id only for tenant-specific incidents, one per company per month", async () => {
    await api.recordIncident("usage.cost_guardrail", "month_2026_12", null, s.coA.id);
    await api.recordIncident("usage.cost_guardrail", "month_2026_12", null, s.coA.id);
    await api.recordIncident("usage.cost_guardrail", "month_2026_12", null, s.coB.id);
    const rows = await incidentsFor("usage.cost_guardrail");
    expect(rows.map((r) => r.company_id).sort()).toEqual([s.coA.id, s.coB.id].sort());
    const a = rows.find((r) => r.company_id === s.coA.id)!;
    expect(a.occurrence_count).toBe(2);
    const alerts = await outboxFor(a.id);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.payload_json.companyId).toBe(s.coA.id);
  });

  it("reports 100% usage and the cost guardrail from M7's usage hook", async () => {
    await db.conn`update public.system_incidents set status = 'resolved'
                   where event_type in ('usage.cost_guardrail', 'usage.allowance_exhausted')`;
    const [price] = await db.conn<{ id: string }[]>`select id from public.ai_model_prices
      where provider = 'voyage' and model_id = 'voyage-4-lite' order by effective_from desc limit 1`;
    await db.asApi(s.coA.id, s.users.aAdmin.id);
    // R700 of AI cost on an R2,999 plan: ~5,980 units (over 100%) and over 20% of the fee.
    await db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens,
         estimated_cost_usd, estimated_cost_zar, idempotency_key)
        values (${s.coA.id}, ${s.users.aAdmin.id}, 'query_embedding', 'voyage', 'voyage-4-lite', ${price!.id}, 10,
                0, 700::numeric, ${`embed-query:${randomUUID()}`})`;
    await db.resetContext();
    const store = new PgUsageStore(db.database);
    const ctx = {
      companyId: s.coA.id,
      userId: s.users.aAdmin.id,
      role: "company_admin" as const,
      membershipId: s.memberships.aAdmin,
    };
    await store.asTenant(ctx, (u) => u.recordCrossings("req-usage"));
    await store.asTenant(ctx, (u) => u.recordCrossings("req-usage-2")); // same month: no second alert

    const exhausted = (await incidentsFor("usage.allowance_exhausted")).filter(
      (r) => r.status !== "resolved",
    );
    expect(exhausted).toHaveLength(1);
    expect(exhausted[0]).toMatchObject({ company_id: s.coA.id, occurrence_count: 1 });
    expect(exhausted[0]!.detail_code).toMatch(/^month_\d{4}_\d{2}$/);
    const guardrail = (await incidentsFor("usage.cost_guardrail")).filter((r) => r.status !== "resolved");
    expect(guardrail).toHaveLength(1);
    expect(await outboxFor(guardrail[0]!.id)).toHaveLength(1);
  });

  it("adds alert delivery counts to the platform health check", async () => {
    await db.asApi(null, s.users.platformOwner.id);
    const [h] = await db.conn<
      { h: { alerts: Record<string, number | null> } }[]
    >`select app.platform_health() as h`;
    await db.resetContext();
    expect(h!.h.alerts).toMatchObject({ pending: expect.any(Number), deadLetter: expect.any(Number) });
    expect(h!.h.alerts.openIncidents).toBeGreaterThan(0);
  });
});
