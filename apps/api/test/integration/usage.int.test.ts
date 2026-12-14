import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgUsageStore } from "../../src/usage/pg-store";
import type { TenantContext } from "../../src/tenancy/types";

/**
 * M7 database rules in Postgres (dev project, one transaction, rolled back): migration 0016 + policy 0006.
 *   - new companies get an Essential trial; one current subscription per company;
 *   - the usage_events trigger stamps the unit rate and units (cost ÷ R0.117048); clients can't set them;
 *   - only the worker records document embeddings, and they don't count toward the allowance;
 *   - company_usage_state / usage_record_crossings / company_dashboard check membership and role;
 *   - warnings fire once per month and threshold and queue one notify.email job;
 *   - seat caps on invitations and memberships;
 *   - usage_blocks / usage_alerts are not reachable directly; platform functions need a platform admin.
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M7 plans and usage on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let voyagePriceId: string;
  let ctxA: TenantContext;

  /** Records a query-embedding event for the current api context with this ZAR cost. */
  async function meter(
    companyId: string,
    userId: string,
    costZar: string,
    key = `embed-query:${randomUUID()}`,
  ) {
    await asApiQuery(
      companyId,
      userId,
      () => db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens,
         estimated_cost_usd, estimated_cost_zar, idempotency_key)
        values (${companyId}, ${userId}, 'query_embedding', 'voyage', 'voyage-4-lite', ${voyagePriceId}, 10,
                0, ${costZar}::numeric, ${key})`,
    );
  }

  /**
   * Runs `fn` as app_api with this context, then resets. On an error the context is NOT reset here: the
   * transaction is aborted until db.attempt() rolls back to its savepoint, which also undoes the SET LOCAL role.
   */
  async function asApiQuery<T>(companyId: string | null, userId: string | null, fn: () => Promise<T>) {
    await db.asApi(companyId, userId);
    const result = await fn();
    await db.resetContext();
    return result;
  }

  async function usageState(companyId: string, userId: string) {
    return asApiQuery(companyId, userId, async () => {
      const [r] = await db.conn<
        Record<string, unknown>[]
      >`select plan_code, unit_allowance, block_units, units_used::text as units_used, seat_cap, seats_used,
               pending_invites, features from app.company_usage_state()`;
      return r!;
    });
  }

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    const [p] = await db.conn<{ id: string }[]>`select id from public.ai_model_prices
      where provider = 'voyage' and model_id = 'voyage-4-lite' order by effective_from desc limit 1`;
    voyagePriceId = p!.id;
    ctxA = {
      companyId: s.coA.id,
      userId: s.users.aAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.aAdmin,
    };
  });

  afterAll(async () => {
    await db?.rollback();
  });

  it("gives every new company exactly one current Essential trial", async () => {
    const rows = await db.conn<{ code: string; status: string }[]>`
      select p.code, s.status from public.tenant_subscriptions s join public.plan_catalog p on p.id = s.plan_catalog_id
       where s.company_id = ${s.coA.id}`;
    expect(rows).toEqual([{ code: "essential", status: "trial" }]);
    const [c] = await db.conn<
      { plan_code: string }[]
    >`select plan_code from public.companies where id = ${s.coA.id}`;
    expect(c!.plan_code).toBe("essential");
    const dup = await db.attempt(
      () => db.conn`insert into public.tenant_subscriptions (company_id, plan_catalog_id, status)
        select ${s.coA.id}, id, 'active' from public.plan_catalog where code = 'business' and version = 1`,
    );
    expect(dup).toMatchObject({ ok: false, code: "23505" });
  });

  it("stamps units from the cost and the rate in force; the API can't set them", async () => {
    const key = `embed-query:${randomUUID()}`;
    await meter(s.coA.id, s.users.aAdmin.id, "0.117048", key);
    const [e] = await db.conn<{ units: string; rate: string | null; counts: boolean }[]>`
      select standard_units_consumed::text as units, ai_unit_rate_id as rate, counts_toward_allowance as counts
        from public.usage_events where company_id = ${s.coA.id} and idempotency_key = ${key}`;
    expect(e).toMatchObject({ units: "1.0000", counts: true });
    expect(e!.rate).toMatch(/^[0-9a-f-]{36}$/);

    const forged = await db.attempt(() =>
      asApiQuery(
        s.coA.id,
        s.users.aAdmin.id,
        () => db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, estimated_cost_usd,
         estimated_cost_zar, standard_units_consumed, idempotency_key)
        values (${s.coA.id}, ${s.users.aAdmin.id}, 'query_embedding', 'voyage', 'voyage-4-lite', ${voyagePriceId},
                1, 0, 5, 0, ${`embed-query:${randomUUID()}`})`,
      ),
    );
    expect(forged).toMatchObject({ ok: false, code: "42501" });

    const again = await db.attempt(() => meter(s.coA.id, s.users.aAdmin.id, "0.1", key));
    expect(again).toMatchObject({ ok: false, code: "23505" }); // idempotent: the same key never meters twice
  });

  it("lets only the worker record document embeddings, which don't count toward the allowance", async () => {
    const apiTry = await db.attempt(() =>
      asApiQuery(
        s.coA.id,
        s.users.aAdmin.id,
        () => db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, estimated_cost_usd,
         estimated_cost_zar, idempotency_key)
        values (${s.coA.id}, null, 'document_embedding', 'voyage', 'voyage-4-lite', ${voyagePriceId}, 1, 0, 1,
                ${`doc-embed:${randomUUID()}`})`,
      ),
    );
    expect(apiTry).toMatchObject({ ok: false, code: "42501" });

    const key = `doc-embed:${randomUUID()}`;
    await db.conn`set local role app_worker`;
    await db.conn`select set_config('app.company_id', ${s.coA.id}, true), set_config('app.user_id', '', true)`;
    try {
      await db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, estimated_cost_usd,
         estimated_cost_zar, idempotency_key)
        values (${s.coA.id}, null, 'document_embedding', 'voyage', 'voyage-4-lite', ${voyagePriceId}, 100, 0,
                ${"500.000000"}::numeric, ${key})`;
      const chat = await db.attempt(
        () => db.conn`insert into public.usage_events
          (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, estimated_cost_usd,
           estimated_cost_zar, idempotency_key)
          values (${s.coA.id}, null, 'chat_completion', 'voyage', 'voyage-4-lite', ${voyagePriceId}, 1, 0, 1,
                  ${`chat:${randomUUID()}`})`,
      );
      expect(chat).toMatchObject({ ok: false, code: "42501" });
    } finally {
      await db.resetContext();
    }
    const [e] = await db.conn<{ counts: boolean }[]>`select counts_toward_allowance as counts
      from public.usage_events where company_id = ${s.coA.id} and idempotency_key = ${key}`;
    expect(e!.counts).toBe(false);
    // R500 of document embedding is not in the customer's units.
    expect(Number((await usageState(s.coA.id, s.users.aEmployee.id)).units_used)).toBeLessThan(2);
  });

  it("shows a member their company's plan and usage, and nothing to outsiders", async () => {
    const a = await usageState(s.coA.id, s.users.aEmployee.id);
    expect(a).toMatchObject({ plan_code: "essential", unit_allowance: 1000, block_units: 0, seat_cap: 50 });
    expect(a.features).toMatchObject({ assistant: true, usage_dashboard: true });

    const b = await usageState(s.coB.id, s.users.bAdmin.id);
    expect(Number(b.units_used)).toBe(0); // A's usage never shows in B

    const outsider = await db.attempt(() =>
      asApiQuery(s.coA.id, s.users.loner.id, () => db.conn`select * from app.company_usage_state()`),
    );
    expect(outsider).toMatchObject({ ok: false, code: "OTNF1" });
    const wrongCompany = await db.attempt(() =>
      asApiQuery(s.coB.id, s.users.aAdmin.id, () => db.conn`select * from app.company_usage_state()`),
    );
    expect(wrongCompany).toMatchObject({ ok: false, code: "OTNF1" });
  });

  it("records the 80% and 100% warnings once each and queues one email job for company admins", async () => {
    const crossings = () =>
      asApiQuery(s.coA.id, s.users.aEmployee.id, async () =>
        (
          await db.conn<{ threshold: number }[]>`select threshold from app.usage_record_crossings('it-req')`
        ).map((r) => Number(r.threshold)),
      );
    expect(await crossings()).toEqual([]);
    await meter(s.coA.id, s.users.aEmployee.id, "93.638400"); // 800 units
    expect(await crossings()).toEqual([80]);
    expect(await crossings()).toEqual([]);
    await meter(s.coA.id, s.users.aEmployee.id, "23.409600"); // +200 units → 1001 with the 1 above
    expect(await crossings()).toEqual([100]);

    const jobs = await db.conn<{ idempotency_key: string; payload_json: Record<string, unknown> }[]>`
      select idempotency_key, payload_json from public.jobs
       where company_id = ${s.coA.id} and type = 'notify.email' order by created_at, idempotency_key`;
    expect(jobs.map((j) => j.payload_json.threshold).sort()).toEqual([100, 80]);
    for (const j of jobs) {
      expect(j.payload_json).toMatchObject({ template: "usage_threshold", recipients: [s.users.aAdmin.id] });
      expect(Object.keys(j.payload_json).sort()).toEqual(["period", "recipients", "template", "threshold"]);
      expect(j.idempotency_key).toMatch(/^usage-threshold:\d{4}-\d{2}:(80|100)$/);
    }
    const state = await usageState(s.coA.id, s.users.aEmployee.id);
    expect(Number(state.units_used)).toBeGreaterThanOrEqual(1000);
  });

  it("PgUsageStore reads the same state through the API role", async () => {
    const store = new PgUsageStore(db.database);
    const state = await store.asTenant(ctxA, (sc) => sc.state());
    expect(state).toMatchObject({ planCode: "essential", unitAllowance: 1000, subscriptionStatus: "trial" });
    expect(Number(state.unitsUsed)).toBeGreaterThanOrEqual(1000);
  });

  it("keeps usage_blocks and usage_alerts out of direct reach", async () => {
    for (const table of ["usage_blocks", "usage_alerts"]) {
      const r = await db.attempt(() =>
        asApiQuery(s.coA.id, s.users.aAdmin.id, () => db.conn.unsafe(`select * from public.${table}`)),
      );
      expect(r).toMatchObject({ ok: false, code: "42501" });
    }
  });

  it("platform functions need a platform admin and see aggregates for every company", async () => {
    const denied = await db.attempt(() =>
      asApiQuery(null, s.users.aAdmin.id, () => db.conn`select * from app.platform_usage_overview('it')`),
    );
    expect(denied).toMatchObject({ ok: false, code: "OTPA1" });

    const rows = await asApiQuery(
      null,
      s.users.platformOwner.id,
      () =>
        db.conn<{ company_id: string; plan_code: string; units_used: string; cost_zar: string }[]>`
        select company_id, plan_code, units_used::text as units_used, cost_zar::text as cost_zar
          from app.platform_usage_overview('it')`,
    );
    const a = rows.find((r) => r.company_id === s.coA.id)!;
    expect(a.plan_code).toBe("essential");
    expect(Number(a.cost_zar)).toBeGreaterThan(500); // includes the document embedding cost
    expect(rows.some((r) => r.company_id === s.coB.id)).toBe(true);
  });

  it("platform admin adds a block (units and price from the plan) and changes the plan", async () => {
    const asOwner = <T>(fn: () => Promise<T>) => asApiQuery(null, s.users.platformOwner.id, fn);
    const [b] = await asOwner(
      () => db.conn<{ units: number; price_zar: string }[]>`
        select units, price_zar::text as price_zar from app.platform_add_usage_block(${s.coA.id}::uuid, 2, 'IT', 'it')`,
    );
    expect(b).toEqual({ units: 2000, price_zar: "1198.00" });
    expect((await usageState(s.coA.id, s.users.aAdmin.id)).block_units).toBe(2000);

    const bad = await db.attempt(() =>
      asOwner(
        () => db.conn`select app.platform_set_subscription(${s.coA.id}::uuid, 'enterprise', 1, 'active',
        null, null, 'it')`,
      ),
    );
    expect(bad).toMatchObject({ ok: false, code: "OTPL1" });
    const tooMany = await db.attempt(() =>
      asOwner(() => db.conn`select * from app.platform_add_usage_block(${s.coA.id}::uuid, 21, null, 'it')`),
    );
    expect(tooMany).toMatchObject({ ok: false, code: "OTST1" });

    await asOwner(
      () => db.conn`select app.platform_set_subscription(${s.coA.id}::uuid, 'professional', 1, 'active',
        null, 5000, 'it')`,
    );
    const after = await usageState(s.coA.id, s.users.aAdmin.id);
    expect(after).toMatchObject({ plan_code: "professional", unit_allowance: 5000, seat_cap: 150 });
    const subs = await db.conn<{ status: string }[]>`select status from public.tenant_subscriptions
      where company_id = ${s.coA.id} order by created_at`;
    expect(subs.map((x) => x.status).sort()).toEqual(["active", "cancelled"]);
    const audit = await db.conn<{ action: string }[]>`select action from public.audit_events
      where company_id = ${s.coA.id} and action in ('subscription.changed', 'usage_block.granted')`;
    expect(audit.map((x) => x.action).sort()).toEqual(["subscription.changed", "usage_block.granted"]);
  });

  it("enforces the seat cap on new invitations and new members", async () => {
    // A has 2 members + 1 pending invitation (seed): cap it at exactly 3.
    await db.conn`update public.companies set employee_limit = 3 where id = ${s.coB.id}`;
    await db.conn`update public.companies set employee_limit = 3 where id = ${s.coA.id}`;
    const invite = await db.attempt(
      () => db.conn`insert into public.company_invitations (company_id, email, role, expires_at)
        values (${s.coA.id}, ${`extra-${randomUUID().slice(0, 8)}@it.owentech.invalid`}, 'employee',
                now() + interval '7 days')`,
    );
    expect(invite).toMatchObject({ ok: false, code: "OTSL1" });

    // Members only count active members: 2 of 3, so one more may join, but not a second.
    await db.conn`insert into public.company_memberships (company_id, user_id, role)
      values (${s.coA.id}, ${s.users.invitee.id}, 'employee')`;
    const member = await db.attempt(
      () => db.conn`insert into public.company_memberships (company_id, user_id, role)
        values (${s.coA.id}, ${s.users.loner.id}, 'employee')`,
    );
    expect(member).toMatchObject({ ok: false, code: "OTSL1" });

    // Freeing a seat (withdrawing the invitation) is always allowed, and B is unaffected.
    await db.conn`update public.company_invitations set status = 'revoked', revoked_at = now()
      where id = ${s.invitations.a}`;
    const bInvite = await db.attempt(
      () => db.conn`insert into public.company_invitations (company_id, email, role, expires_at)
        values (${s.coB.id}, ${`b2-${randomUUID().slice(0, 8)}@it.owentech.invalid`}, 'employee',
                now() + interval '7 days')`,
    );
    expect(bInvite.ok).toBe(true);
  });

  it("the company dashboard is for admins and HR managers, with totals and no free text", async () => {
    const conv = randomUUID();
    const secret = `Secret question ${randomUUID()}`;
    await db.conn`insert into public.conversations (id, company_id, user_id, title)
      values (${conv}, ${s.coA.id}, ${s.users.aEmployee.id}, 'Q')`;
    const q = randomUUID();
    await db.conn`insert into public.messages (id, company_id, conversation_id, user_id, role, content, client_message_id, status)
      values (${q}, ${s.coA.id}, ${conv}, ${s.users.aEmployee.id}, 'user', ${secret}, ${randomUUID()}, 'complete')`;
    await db.conn`insert into public.messages (id, company_id, conversation_id, role, content, reply_to_id, outcome, abstain_reason, route)
      values (${randomUUID()}, ${s.coA.id}, ${conv}, 'assistant', ${`Answer to ${secret}`}, ${q}, 'abstained',
              'not_in_documents', 'none')`;

    const denied = await db.attempt(() =>
      asApiQuery(s.coA.id, s.users.aEmployee.id, () => db.conn`select app.company_dashboard()`),
    );
    expect(denied).toMatchObject({ ok: false, code: "OTNF1" });

    const [r] = await asApiQuery(
      s.coA.id,
      s.users.aAdmin.id,
      () => db.conn<{ d: Record<string, unknown> }[]>`select app.company_dashboard() as d`,
    );
    const d = r!.d;
    expect(d.activeUsers).toBe(1);
    expect(d.answers).toEqual({ answered: 0, abstained: 1 });
    expect(d.abstentionReasons).toEqual([{ reason: "not_in_documents", count: 1 }]);
    expect(Array.isArray(d.unitsByDay)).toBe(true);
    const raw = JSON.stringify(d);
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain("@it.owentech.invalid");
  });
});
