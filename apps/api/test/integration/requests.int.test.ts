import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgRequestStore } from "../../src/requests/pg-store";
import type { TenantContext } from "../../src/tenancy/types";

/**
 * M6 database rules in Postgres (dev project, one transaction, rolled back): migration 0015 + policy 0005.
 *   - RLS: requesters see their own requests; active admins/HR managers see the company's; nothing crosses
 *     companies; comments follow the request;
 *   - insert policy: requester = caller, linked chat message must be the caller's own abstention;
 *   - guard trigger: status machine, requester limits, 14-day reopen, assignee must be active admin/HR,
 *     closed is final; per-company numbering;
 *   - grants: no deletes, comments append-only, immutable columns not grantable;
 *   - app.member_emails() for the worker: active members of the current company only;
 *   - PgRequestStore end to end.
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M6 HR requests on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let store: PgRequestStore;
  const people = { hr: { id: "", email: "" }, emp2: { id: "", email: "" }, gone: { id: "", email: "" } };
  const ctx = {} as Record<"emp" | "emp2" | "hr" | "admin" | "bAdmin", TenantContext>;
  const ids = {
    empReq: "",
    emp2Req: "",
    bReq: "",
    conv2: randomUUID(),
    abst2: randomUUID(),
    convEmp: randomUUID(),
    abstEmp: randomUUID(),
  };

  async function mkMember(label: string, role: string, status = "active") {
    const id = randomUUID();
    const email = `${label}-${id.slice(0, 8)}@it.owentech.invalid`;
    await db.conn`insert into auth.users (id, email, aud, role, email_confirmed_at)
      values (${id}, ${email}, 'authenticated', 'authenticated', now())`;
    await db.conn`insert into public.user_profiles (id, email, full_name) values (${id}, ${email}, ${`IT ${label}`})`;
    const [m] = await db.conn<
      { id: string }[]
    >`insert into public.company_memberships (company_id, user_id, role, status)
      values (${s.coA.id}, ${id}, ${role}, ${status}) returning id`;
    return { id, email, membershipId: m!.id };
  }

  async function seedAbstention(userId: string, convId: string, msgId: string) {
    await db.conn`insert into public.conversations (id, company_id, user_id, title) values (${convId}, ${s.coA.id}, ${userId}, 'Q')`;
    const q = randomUUID();
    await db.conn`insert into public.messages (id, company_id, conversation_id, user_id, role, content, client_message_id, status)
      values (${q}, ${s.coA.id}, ${convId}, ${userId}, 'user', 'Can I buy leave?', ${randomUUID()}, 'complete')`;
    await db.conn`insert into public.messages (id, company_id, conversation_id, role, content, reply_to_id, outcome, abstain_reason, route)
      values (${msgId}, ${s.coA.id}, ${convId}, 'assistant', 'Not in the documents.', ${q}, 'abstained', 'no_evidence', 'none')`;
  }

  const create = (c: TenantContext, extra: { sourceMessageId?: string; conversationId?: string } = {}) =>
    store.asTenant(c, (sc) =>
      sc.insertRequest({
        id: randomUUID(),
        subject: "Leave question",
        description: "How many days do I have left?",
        category: "leave",
        source: extra.sourceMessageId ? "assistant" : "employee_portal",
        conversationId: extra.conversationId ?? null,
        sourceMessageId: extra.sourceMessageId ?? null,
      }),
    );

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    store = new PgRequestStore(db.database);
    const hr = await mkMember("a-hr", "hr_manager");
    const emp2 = await mkMember("a-emp2", "employee");
    const gone = await mkMember("a-gone", "hr_manager", "deactivated");
    people.hr = hr;
    people.emp2 = emp2;
    people.gone = gone;
    ctx.emp = {
      companyId: s.coA.id,
      userId: s.users.aEmployee.id,
      role: "employee",
      membershipId: s.memberships.aEmployee,
    };
    ctx.admin = {
      companyId: s.coA.id,
      userId: s.users.aAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.aAdmin,
    };
    ctx.hr = { companyId: s.coA.id, userId: hr.id, role: "hr_manager", membershipId: hr.membershipId };
    ctx.emp2 = { companyId: s.coA.id, userId: emp2.id, role: "employee", membershipId: emp2.membershipId };
    ctx.bAdmin = {
      companyId: s.coB.id,
      userId: s.users.bAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.bAdmin,
    };
    await seedAbstention(emp2.id, ids.conv2, ids.abst2);
    await seedAbstention(s.users.aEmployee.id, ids.convEmp, ids.abstEmp);

    ids.empReq = (await create(ctx.emp, { sourceMessageId: ids.abstEmp, conversationId: ids.convEmp })).id;
    ids.emp2Req = (await create(ctx.emp2)).id;
    ids.bReq = (await create(ctx.bAdmin)).id;
    await store.asTenant(ctx.hr, (sc) =>
      sc.insertComment({ id: randomUUID(), requestId: ids.empReq, body: "Checking." }),
    );
  });

  afterAll(async () => {
    await db?.rollback();
  });

  async function as<T>(c: { companyId: string | null; userId: string | null }, fn: () => Promise<T>) {
    return db.attempt(async () => {
      await db.asApi(c.companyId, c.userId);
      return fn();
    });
  }
  const count = async (c: { companyId: string | null; userId: string | null }, table: string) => {
    const r = await as(
      c,
      async () =>
        (await db.conn.unsafe<{ n: number }[]>(`select count(*)::int as n from public.${table}`))[0]!.n,
    );
    if (!r.ok) throw new Error(`count failed: ${r.code}`);
    return r.value;
  };

  describe("numbering and the store", () => {
    it("numbers requests per company and links the employee's own abstention", async () => {
      const res = await db.attempt(() =>
        store.asTenant(ctx.emp, async (sc) => ({
          mine: await sc.getRequest(ids.empReq),
          bySource: await sc.getRequestBySourceMessage(ids.abstEmp),
          comments: await sc.listComments(ids.empReq),
          managers: await sc.listManagers(),
          emails: await sc.emailsEnabled(),
        })),
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.mine).toMatchObject({
        number: 1,
        source: "assistant",
        conversationId: ids.convEmp,
        commentCount: 1,
      });
      expect(res.value.bySource?.id).toBe(ids.empReq);
      expect(res.value.comments[0]).toMatchObject({
        body: "Checking.",
        authorManages: true,
        authorName: "IT a-hr",
      });
      // Active admins and HR managers only (not the deactivated HR manager).
      expect(res.value.managers.map((m) => m.userId).sort()).toEqual(
        [s.users.aAdmin.id, people.hr.id].sort(),
      );
      expect(res.value.emails).toBe(true);
      const b = await db.attempt(() => store.asTenant(ctx.bAdmin, (sc) => sc.getRequest(ids.bReq)));
      expect(b.ok && b.value?.number).toBe(1);
    });
  });

  describe("RLS", () => {
    it("requesters see their own; admins and HR managers see the company's; nothing crosses companies", async () => {
      expect(await count(ctx.emp, "hr_requests")).toBe(1);
      expect(await count(ctx.emp2, "hr_requests")).toBe(1);
      expect(await count(ctx.hr, "hr_requests")).toBe(2);
      expect(await count(ctx.admin, "hr_requests")).toBe(2);
      expect(await count(ctx.bAdmin, "hr_requests")).toBe(1);
      expect(await count({ companyId: s.coB.id, userId: s.users.aEmployee.id }, "hr_requests")).toBe(0);
      expect(await count({ companyId: null, userId: s.users.aEmployee.id }, "hr_requests")).toBe(0);
      expect(await count({ companyId: s.coA.id, userId: people.gone.id }, "hr_requests")).toBe(0);
    });

    it("comments follow the request", async () => {
      expect(await count(ctx.emp, "hr_request_comments")).toBe(1);
      expect(await count(ctx.emp2, "hr_request_comments")).toBe(0);
      expect(await count(ctx.bAdmin, "hr_request_comments")).toBe(0);
      const r = await as(
        ctx.emp2,
        () =>
          db.conn`insert into public.hr_request_comments (company_id, request_id, author_user_id, body)
          values (${s.coA.id}, ${ids.empReq}, ${people.emp2.id}, 'peek')`,
      );
      expect(r).toEqual({ ok: false, code: "42501" });
    });

    it("can't raise a request for someone else, or from a colleague's chat", async () => {
      const forOther = await as(
        ctx.emp,
        () =>
          db.conn`insert into public.hr_requests (company_id, requester_user_id, subject, description, category, source)
          values (${s.coA.id}, ${people.emp2.id}, 'Spoof', '', 'other', 'employee_portal')`,
      );
      expect(forOther).toEqual({ ok: false, code: "42501" });
      const colleaguesChat = await as(
        ctx.emp,
        () =>
          db.conn`insert into public.hr_requests
            (company_id, requester_user_id, subject, description, category, source, source_message_id, conversation_id)
          values (${s.coA.id}, ${s.users.aEmployee.id}, 'Spoof', '', 'other', 'assistant', ${ids.abst2}, ${ids.conv2})`,
      );
      expect(colleaguesChat).toEqual({ ok: false, code: "42501" });
    });

    it("keeps requester and assignee inside the company (composite foreign keys)", async () => {
      const r = await db.attempt(
        () => db.conn`insert into public.hr_requests (company_id, requester_user_id, subject, description, category, source)
          values (${s.coA.id}, ${s.users.bAdmin.id}, 'Cross', '', 'other', 'employee_portal')`,
      );
      expect(r).toEqual({ ok: false, code: "23503" });
    });
  });

  describe("guard trigger and grants", () => {
    const update = (c: TenantContext, set: string, id = ids.empReq) =>
      as(c, () => db.conn.unsafe(`update public.hr_requests set ${set} where id = $1`, [id]));

    it("limits requesters to withdrawing", async () => {
      expect(await update(ctx.emp, "priority = 'urgent'")).toEqual({ ok: false, code: "OTHR2" });
      expect(await update(ctx.emp, "status = 'resolved'")).toEqual({ ok: false, code: "OTHR1" });
      expect((await update(ctx.emp, "status = 'closed'")).ok).toBe(true);
    });

    it("enforces the HR status machine and the assignee rule", async () => {
      expect(await update(ctx.hr, "status = 'waiting_for_employee'")).toEqual({ ok: false, code: "OTHR1" });
      expect((await update(ctx.hr, "status = 'triaged'")).ok).toBe(true);
      expect(await update(ctx.hr, `assigned_to_user_id = '${s.users.aEmployee.id}'`)).toEqual({
        ok: false,
        code: "OTHR3",
      });
      expect(await update(ctx.hr, `assigned_to_user_id = '${people.gone.id}'`)).toEqual({
        ok: false,
        code: "OTHR3",
      });
      expect((await update(ctx.hr, `assigned_to_user_id = '${s.users.aAdmin.id}'`)).ok).toBe(true);
      // Another company's admin can't even see it.
      const b = await update(ctx.bAdmin, "status = 'resolved'");
      expect(b.ok && b.value).toHaveLength(0);
    });

    it("sets resolved/closed times, allows the 14-day reopen, and makes closed final", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(ctx.hr.companyId, ctx.hr.userId);
        await db.conn`update public.hr_requests set status = 'resolved' where id = ${ids.emp2Req}`;
        const [r] = await db.conn<
          { resolved_at: Date | null }[]
        >`select resolved_at from public.hr_requests where id = ${ids.emp2Req}`;
        await db.asApi(ctx.emp2.companyId, ctx.emp2.userId);
        await db.conn`update public.hr_requests set status = 'in_progress' where id = ${ids.emp2Req}`;
        const [back] = await db.conn<{ status: string; resolved_at: Date | null }[]>`
          select status, resolved_at from public.hr_requests where id = ${ids.emp2Req}`;
        // Resolve again, then pretend it was 15 days ago (owner, with an HR context so the guard allows it).
        await db.asApi(ctx.hr.companyId, ctx.hr.userId);
        await db.conn`update public.hr_requests set status = 'resolved' where id = ${ids.emp2Req}`;
        await db.conn`reset role`;
        await db.conn`update public.hr_requests set resolved_at = now() - interval '15 days' where id = ${ids.emp2Req}`;
        await db.asApi(ctx.emp2.companyId, ctx.emp2.userId);
        const late =
          await db.conn`update public.hr_requests set status = 'in_progress' where id = ${ids.emp2Req}`
            .then(() => "ok")
            .catch((e: { code?: string }) => e.code);
        return { resolvedAt: r!.resolved_at, back, late };
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.resolvedAt).not.toBeNull();
      expect(res.value.back).toMatchObject({ status: "in_progress", resolved_at: null });
      expect(res.value.late).toBe("OTHR1");

      const closed = await db.attempt(async () => {
        await db.asApi(ctx.hr.companyId, ctx.hr.userId);
        await db.conn`update public.hr_requests set status = 'closed' where id = ${ids.emp2Req}`;
        // Each expected failure in its own savepoint, so the next statement still runs.
        const tryCode = async (stmt: () => Promise<unknown>) => {
          await db.conn`savepoint closed_check`;
          try {
            await stmt();
            return "ok";
          } catch (e) {
            return (e as { code?: string }).code;
          } finally {
            await db.conn`rollback to savepoint closed_check`;
          }
        };
        const reopen = await tryCode(
          () => db.conn`update public.hr_requests set status = 'in_progress' where id = ${ids.emp2Req}`,
        );
        const comment = await tryCode(
          () => db.conn`insert into public.hr_request_comments (company_id, request_id, author_user_id, body)
            values (${s.coA.id}, ${ids.emp2Req}, ${people.hr.id}, 'late')`,
        );
        return { reopen, comment };
      });
      expect(closed).toEqual({ ok: true, value: { reopen: "OTHR1", comment: "OTHR1" } });
    });

    it("has no deletes, append-only comments and no grant on immutable columns", async () => {
      for (const stmt of [
        `delete from public.hr_requests`,
        `delete from public.hr_request_comments`,
        `update public.hr_request_comments set body = 'edited'`,
        `update public.hr_requests set number = 99`,
        `update public.hr_requests set requester_user_id = '${people.hr.id}'`,
        `update public.hr_requests set company_id = '${s.coB.id}'`,
      ]) {
        const r = await as(ctx.admin, () => db.conn.unsafe(stmt));
        expect(r, stmt).toEqual({ ok: false, code: "42501" });
      }
    });
  });

  describe("app.member_emails (worker)", () => {
    const asWorker = async (companyId: string | null) => {
      await db.conn`set local role app_worker`;
      await db.conn`select set_config('app.company_id', ${companyId ?? ""}, true), set_config('app.user_id', '', true)`;
    };
    const emails = (companyId: string | null, userIds: string[]) =>
      db.attempt(async () => {
        await asWorker(companyId);
        const rows = await db.conn<{ user_id: string; email: string }[]>`
          select user_id, email from app.member_emails(${userIds}::uuid[])`;
        return rows.map((r) => r.user_id).sort();
      });

    it("returns active members of the job's company only", async () => {
      const all = [s.users.aAdmin.id, people.hr.id, people.gone.id, s.users.bAdmin.id];
      expect(await emails(s.coA.id, all)).toEqual({
        ok: true,
        value: [s.users.aAdmin.id, people.hr.id].sort(),
      });
      expect(await emails(s.coB.id, all)).toEqual({ ok: true, value: [s.users.bAdmin.id] });
      expect(await emails(null, all)).toEqual({ ok: true, value: [] });
    });

    it("can't be called by the API role, and the worker can't read requests", async () => {
      const api = await as(
        ctx.admin,
        () => db.conn`select * from app.member_emails(array[${s.users.aAdmin.id}]::uuid[])`,
      );
      expect(api).toEqual({ ok: false, code: "42501" });
      const read = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return db.conn`select count(*) from public.hr_requests`;
      });
      expect(read).toEqual({ ok: false, code: "42501" });
    });
  });
});
