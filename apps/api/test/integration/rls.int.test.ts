import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";

/**
 * RLS tested directly in Postgres, without the API (M2 plan §4 "RLS", §8 Integration).
 * Runs as the real runtime role `app_api`. All data is created inside one transaction and rolled back.
 */
const reason = skipReason();
if (reason) console.warn(reason);

const TENANT_TABLES = [
  "companies",
  "company_memberships",
  "company_invitations",
  "audit_events",
  "tenant_subscriptions",
] as const;
const ALL_TABLES = [...TENANT_TABLES, "user_profiles", "platform_admins", "plan_catalog"] as const;
const companyKey = (t: string) => (t === "companies" ? "id" : "company_id");

describe.skipIf(!!reason)("RLS (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
  }, 60_000);

  afterAll(async () => {
    await db?.rollback();
  });

  const count = async (table: string, where = "true", params: unknown[] = []) => {
    const rows = await db.conn.unsafe<{ n: number }[]>(
      `select count(*)::int as n from public.${table} where ${where}`,
      params as never[],
    );
    return rows[0]!.n;
  };

  describe("runtime role", () => {
    it("app_api is not superuser, has no BYPASSRLS and cannot log in", async () => {
      const [r] = await db.conn<{ rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }[]>`
        select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = 'app_api'`;
      expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcanlogin: false });
    });

    it("app_api_login (the API's login role) cannot bypass RLS and can only become app_api", async () => {
      const [r] = await db.conn<
        {
          rolsuper: boolean;
          rolbypassrls: boolean;
          rolinherit: boolean;
          rolcreaterole: boolean;
          member_of_app_api: boolean;
          owned: number;
        }[]
      >`
        select r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolcreaterole,
               pg_has_role(r.oid, 'app_api', 'member') as member_of_app_api,
               (select count(*)::int from pg_class c where c.relowner = r.oid) as owned
        from pg_roles r where r.rolname = 'app_api_login'`;
      expect(r).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolinherit: false,
        rolcreaterole: false,
        member_of_app_api: true,
        owned: 0,
      });
    });

    it("app_api owns none of the M2 tables", async () => {
      const rows = await db.conn<{ relname: string }[]>`
        select c.relname from pg_class c join pg_roles r on r.oid = c.relowner
        where c.relnamespace = 'public'::regnamespace and r.rolname = 'app_api'`;
      expect(rows).toEqual([]);
    });

    it("every M2 table has RLS enabled AND forced", async () => {
      const rows = await db.conn<
        { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]
      >`
        select relname, relrowsecurity, relforcerowsecurity from pg_class
        where relnamespace = 'public'::regnamespace and relname = any(${ALL_TABLES as unknown as string[]})`;
      expect(rows).toHaveLength(ALL_TABLES.length);
      for (const r of rows)
        expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    });

    it("browser-facing Supabase roles have no table or function access", async () => {
      for (const role of ["anon", "authenticated"]) {
        for (const t of ALL_TABLES) {
          const [r] = await db.conn<
            { ok: boolean }[]
          >`select has_table_privilege(${role}, ${`public.${t}`}, 'select') as ok`;
          expect(r!.ok, `${role} select ${t}`).toBe(false);
        }
        const [f] = await db.conn<{ ok: boolean }[]>`
          select has_function_privilege(${role}, 'app.platform_list_companies(text)', 'execute') as ok`;
        expect(f!.ok).toBe(false);
      }
    });
  });

  describe("fail closed", () => {
    it("with no app.company_id / app.user_id every tenant table returns 0 rows", async () => {
      await db.asApi(null, null);
      try {
        for (const t of [...TENANT_TABLES, "user_profiles", "platform_admins"])
          expect(await count(t), t).toBe(0);
      } finally {
        await db.resetContext();
      }
    });

    it("the identity-level context (user but no company) still sees no tenant rows", async () => {
      await db.asApi(null, s.users.aAdmin.id);
      try {
        for (const t of TENANT_TABLES) expect(await count(t), t).toBe(0);
        expect(await count("user_profiles")).toBe(1); // own profile only
      } finally {
        await db.resetContext();
      }
    });
  });

  describe("Company A context", () => {
    beforeAll(async () => {
      await db.asApi(s.coA.id, s.users.aAdmin.id);
    });
    afterAll(async () => {
      await db.resetContext();
    });

    it("sees its own rows and 0 rows of Company B in every tenant table", async () => {
      for (const t of TENANT_TABLES) {
        expect(await count(t, `${companyKey(t)} = $1`, [s.coA.id]), `${t} own`).toBeGreaterThan(0);
        expect(await count(t, `${companyKey(t)} = $1`, [s.coB.id]), `${t} other`).toBe(0);
        expect(await count(t, `${companyKey(t)} <> $1`, [s.coA.id]), `${t} any other`).toBe(0);
      }
    });

    it("UPDATE of Company B rows affects 0 rows", async () => {
      const upd = async (q: string, p: unknown[]) => (await db.conn.unsafe(q, p as never[])).count;
      expect(await upd("update public.companies set name = 'pwned' where id = $1", [s.coB.id])).toBe(0);
      expect(
        await upd("update public.company_memberships set role = 'employee' where company_id = $1", [
          s.coB.id,
        ]),
      ).toBe(0);
      expect(
        await upd("update public.company_invitations set status = 'revoked' where company_id = $1", [
          s.coB.id,
        ]),
      ).toBe(0);
    });

    it("DELETE is not granted on any M2 table", async () => {
      for (const t of ALL_TABLES) {
        const r = await db.attempt(() => db.conn.unsafe(`delete from public.${t} where false`));
        expect(r, t).toEqual({ ok: false, code: "42501" });
      }
    });

    it("cannot insert rows for Company B", async () => {
      const r = await db.attempt(
        () => db.conn`insert into public.company_invitations (company_id, email, role, expires_at)
                      values (${s.coB.id}, 'x@it.owentech.invalid', 'company_admin', now() + interval '1 day')`,
      );
      expect(r).toEqual({ ok: false, code: "42501" });
      const a = await db.attempt(
        () => db.conn`insert into public.audit_events (company_id, actor_user_id, action)
                      values (${s.coB.id}, ${s.users.aAdmin.id}, 'company.updated')`,
      );
      expect(a).toEqual({ ok: false, code: "42501" });
    });

    it("cannot create memberships directly or change company status/plan (column grants)", async () => {
      expect(
        await db.attempt(
          () => db.conn`insert into public.company_memberships (company_id, user_id, role)
                        values (${s.coA.id}, ${s.users.loner.id}, 'company_admin')`,
        ),
      ).toEqual({ ok: false, code: "42501" });
      expect(
        await db.attempt(() => db.conn`update public.companies set status = 'active' where id = ${s.coA.id}`),
      ).toEqual({
        ok: false,
        code: "42501",
      });
      expect(
        await db.attempt(
          () => db.conn`update public.companies set plan_code = 'business' where id = ${s.coA.id}`,
        ),
      ).toEqual({
        ok: false,
        code: "42501",
      });
    });

    it("sees profiles of its own members only", async () => {
      expect(await count("user_profiles", "id = $1", [s.users.aEmployee.id])).toBe(1);
      expect(await count("user_profiles", "id = $1", [s.users.bAdmin.id])).toBe(0);
    });

    it("can read the plan catalogue (draft seed rows, ZAR numeric) but not change it", async () => {
      const rows = await db.conn<{ code: string; monthly_fee_zar: string; status: string }[]>`
        select code, monthly_fee_zar::text, status from public.plan_catalog where version = 1 order by plan_catalog.monthly_fee_zar`;
      expect(rows.map((r) => [r.code, r.monthly_fee_zar, r.status])).toEqual([
        ["essential", "2999.00", "draft"],
        ["professional", "7499.00", "draft"],
        ["business", "14999.00", "draft"],
      ]);
      expect(await db.attempt(() => db.conn`update public.plan_catalog set monthly_fee_zar = 0`)).toEqual({
        ok: false,
        code: "42501",
      });
    });

    it("cannot see or add platform admins", async () => {
      expect(await count("platform_admins")).toBe(0);
      expect(
        await db.attempt(
          () => db.conn`insert into public.platform_admins (user_id) values (${s.users.aAdmin.id})`,
        ),
      ).toEqual({
        ok: false,
        code: "42501",
      });
    });
  });

  describe("audit_events is append-only", () => {
    it("app_api can insert for its company as itself, but never update or delete", async () => {
      await db.asApi(s.coA.id, s.users.aAdmin.id);
      try {
        const ins = await db.attempt(
          () =>
            db.conn`insert into public.audit_events (company_id, actor_user_id, action) values (${s.coA.id}, ${s.users.aAdmin.id}, 'company.updated')`,
        );
        expect(ins.ok).toBe(true);
        // Impersonating another actor is refused.
        expect(
          await db.attempt(
            () =>
              db.conn`insert into public.audit_events (company_id, actor_user_id, action) values (${s.coA.id}, ${s.users.aEmployee.id}, 'company.updated')`,
          ),
        ).toEqual({ ok: false, code: "42501" });
        expect(
          await db.attempt(
            () => db.conn`update public.audit_events set action = 'x.y' where company_id = ${s.coA.id}`,
          ),
        ).toEqual({
          ok: false,
          code: "42501",
        });
        expect(
          await db.attempt(() => db.conn`delete from public.audit_events where company_id = ${s.coA.id}`),
        ).toEqual({
          ok: false,
          code: "42501",
        });
      } finally {
        await db.resetContext();
      }
    });

    it("even the table owner cannot UPDATE/DELETE audit rows (trigger)", async () => {
      const r = await db.attempt(
        () => db.conn`update public.audit_events set action = 'x.y' where company_id = ${s.coA.id}`,
      );
      expect(r).toEqual({ ok: false, code: "P0001" });
    });
  });

  describe("SECURITY DEFINER functions", () => {
    it("my_memberships returns only the caller's own active memberships", async () => {
      await db.asApi(null, s.users.aAdmin.id);
      try {
        const rows = await db.conn<{ company_id: string }[]>`select company_id from app.my_memberships()`;
        expect(rows.map((r) => r.company_id)).toEqual([s.coA.id]);
      } finally {
        await db.resetContext();
      }
    });

    it("platform functions refuse non-platform-admins (OTPA1) and work for platform admins", async () => {
      await db.asApi(null, s.users.aAdmin.id);
      try {
        expect(await db.attempt(() => db.conn`select * from app.platform_list_companies('it')`)).toEqual({
          ok: false,
          code: "OTPA1",
        });
        expect(
          await db.attempt(
            () => db.conn`select * from app.platform_set_company_status(${s.coB.id}, 'suspended', 'x', 'it')`,
          ),
        ).toEqual({ ok: false, code: "OTPA1" });
      } finally {
        await db.resetContext();
      }
      await db.asApi(null, s.users.platformOwner.id);
      try {
        const r = await db.attempt(
          () =>
            db.conn<
              { id: string; member_count: number }[]
            >`select id, member_count from app.platform_list_companies('it')`,
        );
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.find((c) => c.id === s.coA.id)?.member_count).toBe(2);
      } finally {
        await db.resetContext();
      }
    });

    it("accept_invitation refuses a different email (OTEM1) and unknown ids (OTNF1)", async () => {
      await db.asApi(null, s.users.aAdmin.id);
      try {
        expect(
          await db.attempt(
            () =>
              db.conn`select * from app.accept_invitation(${s.invitations.b}, ${s.users.aAdmin.email}, null, 'it')`,
          ),
        ).toEqual({ ok: false, code: "OTEM1" });
        // Security review M1: the email argument is no longer trusted. Passing the invitee's address while
        // signed in as someone else must still fail, because the function reads auth.users itself.
        expect(
          await db.attempt(
            () =>
              db.conn`select * from app.accept_invitation(${s.invitations.b}, ${s.invitations.bEmail}, null, 'it')`,
          ),
        ).toEqual({ ok: false, code: "OTEM1" });
        expect(
          await db.attempt(
            () =>
              db.conn`select * from app.accept_invitation(gen_random_uuid(), ${s.users.aAdmin.email}, null, 'it')`,
          ),
        ).toEqual({ ok: false, code: "OTNF1" });
      } finally {
        await db.resetContext();
      }
    });

    it("invitation_preview shows the invitee the exact state, and nobody else anything", async () => {
      const [inv] = await db.conn<{ id: string }[]>`
        insert into public.company_invitations (company_id, email, role, expires_at)
        values (${s.coA.id}, ${s.users.invitee.email}, 'line_manager', now() + interval '1 day') returning id`;
      const id = inv!.id;
      const previewAs = async (userId: string) => {
        await db.asApi(null, userId);
        try {
          const [r] = await db.conn<
            {
              status: string;
              company_name: string;
              role: string;
              accepted_by_me: boolean;
              already_member: boolean;
            }[]
          >`select status, company_name, role, accepted_by_me, already_member from app.invitation_preview(${id})`;
          return r!;
        } finally {
          await db.resetContext();
        }
      };

      expect(await previewAs(s.users.invitee.id)).toEqual({
        status: "pending",
        company_name: s.coA.name,
        role: "line_manager",
        accepted_by_me: false,
        already_member: false,
      });
      await db.conn`update public.company_invitations set expires_at = now() - interval '1 minute' where id = ${id}`;
      expect((await previewAs(s.users.invitee.id)).status).toBe("expired");
      await db.conn`update public.company_invitations set expires_at = now() + interval '1 day', status = 'revoked' where id = ${id}`;
      expect((await previewAs(s.users.invitee.id)).status).toBe("revoked");
      await db.conn`update public.company_invitations set status = 'pending' where id = ${id}`;
      await db.conn`update public.companies set status = 'suspended' where id = ${s.coA.id}`;
      try {
        expect((await previewAs(s.users.invitee.id)).status).toBe("unavailable");
      } finally {
        await db.conn`update public.companies set status = 'active' where id = ${s.coA.id}`;
      }

      // Another user (even a Company A admin), an unconfirmed address, an unknown id.
      for (const [userId, code] of [
        [s.users.aAdmin.id, "OTEM1"],
        [s.users.unconfirmed.id, "OTEM1"],
      ] as const) {
        await db.asApi(null, userId);
        try {
          expect(await db.attempt(() => db.conn`select * from app.invitation_preview(${id})`)).toEqual({
            ok: false,
            code,
          });
        } finally {
          await db.resetContext();
        }
      }
      await db.asApi(null, s.users.invitee.id);
      try {
        expect(
          await db.attempt(() => db.conn`select * from app.invitation_preview(gen_random_uuid())`),
        ).toEqual({ ok: false, code: "OTNF1" });
      } finally {
        await db.resetContext();
      }
      await db.conn`delete from public.company_invitations where id = ${id}`;
    });

    it("all functions fail closed without a user context (OTUN1)", async () => {
      await db.asApi(null, null);
      try {
        expect(await db.attempt(() => db.conn`select * from app.platform_list_companies('it')`)).toEqual({
          ok: false,
          code: "OTUN1",
        });
        expect(
          await db.attempt(
            () =>
              db.conn`select * from app.accept_invitation(${s.invitations.b}, ${s.invitations.bEmail}, null, 'it')`,
          ),
        ).toEqual({ ok: false, code: "OTUN1" });
        expect(
          await db.attempt(() => db.conn`select * from app.invitation_preview(${s.invitations.b})`),
        ).toEqual({ ok: false, code: "OTUN1" });
        expect(await db.conn`select * from app.my_memberships()`).toHaveLength(0);
      } finally {
        await db.resetContext();
      }
    });
  });

  // Security review L1 (migration 0020): the database repeats the API's role rules, so a missed check in a
  // route or service can't let someone change members, invitations or company settings above their role.
  describe("role guards (migration 0020)", () => {
    let hrMgr: { id: string; membership: string };
    let adminInvite: string;

    beforeAll(async () => {
      await db.resetContext();
      const id = randomUUID();
      const email = `a-hr-${id.slice(0, 8)}@it.owentech.invalid`;
      await db.conn`insert into auth.users (id, email, aud, role, email_confirmed_at)
        values (${id}, ${email}, 'authenticated', 'authenticated', now())`;
      await db.conn`insert into public.user_profiles (id, email, full_name) values (${id}, ${email}, 'IT a-hr')`;
      const [m] = await db.conn<{ id: string }[]>`
        insert into public.company_memberships (company_id, user_id, role)
        values (${s.coA.id}, ${id}, 'hr_manager') returning id`;
      hrMgr = { id, membership: m!.id };
      const [inv] = await db.conn<{ id: string }[]>`
        insert into public.company_invitations (company_id, email, role, expires_at)
        values (${s.coA.id}, ${`a-admin-invitee-${id.slice(0, 8)}@it.owentech.invalid`}, 'company_admin',
                now() + interval '7 days') returning id`;
      adminInvite = inv!.id;
    });

    const as = async <T>(userId: string, fn: () => Promise<T>) => {
      await db.asApi(s.coA.id, userId);
      try {
        return await db.attempt(fn);
      } finally {
        await db.resetContext();
      }
    };
    const invite = (role: string) => () =>
      db.conn`insert into public.company_invitations (company_id, email, role, status, expires_at)
              values (${s.coA.id}, ${`guard-${randomUUID().slice(0, 8)}@it.owentech.invalid`}, ${role}, 'pending',
                      now() + interval '1 day')`;

    it("an employee can't change members, invite anyone or edit company settings", async () => {
      const emp = s.users.aEmployee.id;
      expect(
        await as(
          emp,
          () =>
            db.conn`update public.company_memberships set role = 'company_admin' where id = ${s.memberships.aEmployee}`,
        ),
      ).toEqual({ ok: false, code: "OTRG1" });
      expect(await as(emp, invite("employee"))).toEqual({ ok: false, code: "OTRG1" });
      expect(
        await as(emp, () => db.conn`update public.companies set name = 'pwned' where id = ${s.coA.id}`),
      ).toEqual({ ok: false, code: "OTRG1" });
      expect(
        await as(
          emp,
          () => db.conn`update public.companies set hr_request_emails = false where id = ${s.coA.id}`,
        ),
      ).toEqual({ ok: false, code: "OTRG1" });
    });

    it("an HR manager invites only line managers and employees, and only when the company allows it", async () => {
      expect((await as(hrMgr.id, invite("employee"))).ok).toBe(true);
      expect((await as(hrMgr.id, invite("line_manager"))).ok).toBe(true);
      expect(await as(hrMgr.id, invite("hr_manager"))).toEqual({ ok: false, code: "OTRG1" });
      expect(await as(hrMgr.id, invite("company_admin"))).toEqual({ ok: false, code: "OTRG1" });
      expect(
        await as(
          hrMgr.id,
          () => db.conn`update public.company_invitations set status = 'revoked' where id = ${adminInvite}`,
        ),
        "revoking an admin invitation",
      ).toEqual({ ok: false, code: "OTRG1" });
      expect(
        await as(
          hrMgr.id,
          () =>
            db.conn`update public.company_invitations set role = 'company_admin' where id = ${s.invitations.a}`,
        ),
        "raising an invitation to admin",
      ).toEqual({ ok: false, code: "OTRG1" });
      expect(
        await as(
          hrMgr.id,
          () =>
            db.conn`update public.company_memberships set role = 'company_admin' where id = ${hrMgr.membership}`,
        ),
        "promoting themselves",
      ).toEqual({ ok: false, code: "OTRG1" });

      await db.conn`update public.companies set hr_managers_can_invite = false where id = ${s.coA.id}`;
      try {
        expect(await as(hrMgr.id, invite("employee"))).toEqual({ ok: false, code: "OTRG1" });
      } finally {
        await db.conn`update public.companies set hr_managers_can_invite = true where id = ${s.coA.id}`;
      }
    });

    it("a company admin can do all of it, but not remove the last active admin", async () => {
      const admin = s.users.aAdmin.id;
      const changed = await as(admin, async () => {
        await db.conn`update public.company_memberships set role = 'line_manager' where id = ${s.memberships.aEmployee}`;
        await invite("company_admin")();
        await db.conn`update public.company_invitations set status = 'revoked' where id = ${adminInvite}`;
        await db.conn`update public.companies set name = 'IT Alpha renamed' where id = ${s.coA.id}`;
        return true;
      });
      expect(changed).toEqual({ ok: true, value: true });
      expect(
        await as(
          admin,
          () =>
            db.conn`update public.company_memberships set role = 'employee' where id = ${s.memberships.aAdmin}`,
        ),
      ).toEqual({ ok: false, code: "OTRG2" });
      expect(
        await as(
          admin,
          () =>
            db.conn`update public.company_memberships set status = 'deactivated' where id = ${s.memberships.aAdmin}`,
        ),
      ).toEqual({ ok: false, code: "OTRG2" });
    });

    it("leaves the owner-run privileged functions and migrations alone (no app_api role)", async () => {
      const r = await db.attempt(
        () =>
          db.conn`update public.company_memberships set role = 'employee' where id = ${s.memberships.aAdmin}`,
      );
      expect(r.ok).toBe(true);
    });
  });
});
