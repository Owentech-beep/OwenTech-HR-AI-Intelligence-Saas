import { describe, it } from "vitest";
import { PgDataStore } from "../../apps/api/src/tenancy/pg-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import {
  openRollbackDatabase,
  seedTwoCompanies,
  skipReason,
} from "../../apps/api/test/integration/db-support";
import { defineIsolationSuite } from "./m2-isolation.suite";

// Full stack: API middleware + PgDataStore + Postgres RLS on the dev database. Rolled back afterwards.
const reason = skipReason();
if (reason) {
  console.warn(reason);
  describe("tenant isolation (M2) — API + Postgres RLS", () => {
    it.skip(reason, () => {});
  });
} else {
  defineIsolationSuite("API + Postgres RLS (dev, rolled back)", async () => {
    const db = await openRollbackDatabase();
    const s = await seedTwoCompanies(db.conn);
    const { app, tokenFor } = await buildTestApp(new PgDataStore(db.database));
    return {
      app,
      aAdmin: `Bearer ${await tokenFor(s.users.aAdmin)}`,
      aEmployee: `Bearer ${await tokenFor(s.users.aEmployee)}`,
      coA: s.coA,
      coB: s.coB,
      bMembershipId: s.memberships.bAdmin,
      bInvitationId: s.invitations.b,
      bInvitationEmail: s.invitations.bEmail,
      async inspectB() {
        // Read as the owner (outside any API context).
        const [c] = await db.conn<
          { name: string; status: string }[]
        >`select name, status from public.companies where id = ${s.coB.id}`;
        const [m] = await db.conn<
          { role: string }[]
        >`select role from public.company_memberships where id = ${s.memberships.bAdmin}`;
        const [i] = await db.conn<
          { status: string }[]
        >`select status from public.company_invitations where id = ${s.invitations.b}`;
        const [n] = await db.conn<
          { n: number }[]
        >`select count(*)::int as n from public.company_memberships where company_id = ${s.coB.id}`;
        return {
          name: c!.name,
          status: c!.status,
          adminRole: m!.role,
          invitationStatus: i!.status,
          memberCount: n!.n,
        };
      },
      teardown: () => db.rollback(),
    };
  });
}
