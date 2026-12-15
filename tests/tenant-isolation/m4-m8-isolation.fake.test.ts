import { FakeDataStore } from "../../apps/api/test/support/fake-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "../../apps/api/test/support/fake-knowledge";
import { FakeEmbedder } from "../../apps/api/test/support/fake-embedder";
import { FakeAssistantWorld, FakeChatProvider } from "../../apps/api/test/support/fake-assistant";
import { FakeRequestWorld } from "../../apps/api/test/support/fake-requests";
import { testWorker } from "../../apps/api/test/support/knowledge-flow";
import { defineM4M8IsolationSuite } from "./m4-m8-isolation.suite";

// API layer + in-memory stores (every store method filters by the scope's company).
defineM4M8IsolationSuite("API + in-memory stores", async () => {
  const store = new FakeDataStore();
  const knowledge = new FakeKnowledgeWorld();
  const assistant = new FakeAssistantWorld(knowledge);
  const requests = new FakeRequestWorld(store, assistant, knowledge);
  const storage = new FakeDocumentStorage();
  const { app, tokenFor } = await buildTestApp(store, {
    knowledge: {
      store: knowledge.knowledgeStore(),
      storage,
      embedder: new FakeEmbedder(),
      minSimilarity: 0.3,
    },
    assistant: { store: assistant.store(), provider: new FakeChatProvider() },
    requests: { store: requests.store() },
  });
  const coA = store.addCompany({ name: "Alpha Foods" });
  const coB = store.addCompany({ name: "Beta Logistics" });
  const member = (companyId: string, email: string, role: "company_admin" | "employee") => {
    const user = store.addUser(email);
    store.addMembership(companyId, user.id, role);
    knowledge.addActiveMember(companyId, user.id, user.email);
    return user;
  };
  const aAdmin = member(coA.id, "admin@alpha.example", "company_admin");
  const aEmployee = member(coA.id, "employee@alpha.example", "employee");
  const bAdmin = member(coB.id, "admin@beta.example", "company_admin");
  const worker = testWorker(knowledge.workerStore(), storage);

  return {
    app,
    storage,
    async runWorker() {
      while ((await worker.tick()) !== null);
    },
    coA,
    coB,
    aAdmin: `Bearer ${await tokenFor(aAdmin)}`,
    aEmployee: `Bearer ${await tokenFor(aEmployee)}`,
    bAdmin: `Bearer ${await tokenFor(bAdmin)}`,
    bAdminEmail: bAdmin.email,
    teardown: async () => {},
  };
});
