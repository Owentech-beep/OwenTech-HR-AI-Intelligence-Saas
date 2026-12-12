import { FakeDataStore } from "../../apps/api/test/support/fake-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { defineIsolationSuite } from "./m2-isolation.suite";

// API layer only (in-memory store). The same suite runs against Postgres + RLS in m2-isolation.int.test.ts.
defineIsolationSuite("API layer, in-memory store", async () => {
  const store = new FakeDataStore();
  const { app, tokenFor } = await buildTestApp(store);
  const coA = store.addCompany({ name: "Alpha Foods", slug: "alpha-foods" });
  const coB = store.addCompany({ name: "Bravo Hotels", slug: "bravo-hotels" });
  const aAdmin = store.addUser("admin@alpha.example");
  const aEmp = store.addUser("emp@alpha.example");
  const bAdmin = store.addUser("admin@bravo.example");
  store.addMembership(coA.id, aAdmin.id, "company_admin");
  store.addMembership(coA.id, aEmp.id, "employee");
  const bMem = store.addMembership(coB.id, bAdmin.id, "company_admin");
  const bInv = store.addInvitation(coB.id, "new@bravo.example", "employee");

  return {
    app,
    aAdmin: `Bearer ${await tokenFor(aAdmin)}`,
    aEmployee: `Bearer ${await tokenFor(aEmp)}`,
    coA,
    coB,
    bMembershipId: bMem.id,
    bInvitationId: bInv.id,
    bInvitationEmail: bInv.email,
    async inspectB() {
      const c = store.state.companies.find((x) => x.id === coB.id)!;
      return {
        name: c.name,
        status: c.status,
        adminRole: store.state.memberships.find((m) => m.id === bMem.id)!.role,
        invitationStatus: store.state.invitations.find((i) => i.id === bInv.id)!.status,
        memberCount: store.state.memberships.filter((m) => m.companyId === coB.id).length,
      };
    },
    async teardown() {},
  };
});
