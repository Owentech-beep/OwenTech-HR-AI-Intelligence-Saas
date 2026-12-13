import { FakeDataStore } from "../../apps/api/test/support/fake-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "../../apps/api/test/support/fake-knowledge";
import { testWorker, uploadSyntheticPolicy } from "../../apps/api/test/support/knowledge-flow";
import { defineM3IsolationSuite } from "./m3-isolation.suite";

// API layer + in-memory stores (every store method filters by the scope's company).
defineM3IsolationSuite("API + in-memory stores", async () => {
  const store = new FakeDataStore();
  const world = new FakeKnowledgeWorld();
  const storage = new FakeDocumentStorage();
  const { app, tokenFor } = await buildTestApp(store, {
    knowledge: { store: world.knowledgeStore(), storage },
  });
  const coA = store.addCompany({ name: "Alpha Foods" });
  const coB = store.addCompany({ name: "Beta Logistics" });
  const aAdmin = store.addUser("admin@alpha.example");
  const bAdmin = store.addUser("admin@beta.example");
  store.addMembership(coA.id, aAdmin.id, "company_admin");
  store.addMembership(coB.id, bAdmin.id, "company_admin");

  const title = "Beta confidential leave policy";
  const bDocumentId = await uploadSyntheticPolicy(app, `Bearer ${await tokenFor(bAdmin)}`, storage, title);
  await testWorker(world.workerStore(), storage).tick();

  return {
    app,
    aAdmin: `Bearer ${await tokenFor(aAdmin)}`,
    coA,
    coB,
    bDocumentId,
    bDocumentTitle: title,
    async inspectB() {
      const doc = world.doc(bDocumentId)!;
      return {
        title: doc.title,
        status: doc.status,
        chunkCount: world.chunksOf(bDocumentId).length,
        documentCount: world.state.docs.filter((d) => d.companyId === coB.id).length,
      };
    },
    teardown: async () => {},
  };
});
