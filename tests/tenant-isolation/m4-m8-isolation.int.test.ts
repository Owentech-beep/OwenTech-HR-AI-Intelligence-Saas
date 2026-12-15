import { describe, it } from "vitest";
import { PgDataStore } from "../../apps/api/src/tenancy/pg-store";
import { PgKnowledgeStore, PgWorkerStore } from "../../apps/api/src/knowledge/pg-store";
import { PgAssistantStore } from "../../apps/api/src/assistant/pg-store";
import { PgRequestStore } from "../../apps/api/src/requests/pg-store";
import { PgUsageStore } from "../../apps/api/src/usage/pg-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { FakeDocumentStorage } from "../../apps/api/test/support/fake-knowledge";
import { FakeEmbedder } from "../../apps/api/test/support/fake-embedder";
import { FakeChatProvider } from "../../apps/api/test/support/fake-assistant";
import { testWorker } from "../../apps/api/test/support/knowledge-flow";
import {
  openRollbackDatabase,
  seedTwoCompanies,
  skipReason,
} from "../../apps/api/test/integration/db-support";
import { defineM4M8IsolationSuite } from "./m4-m8-isolation.suite";

// Full stack on the dev database: API middleware + every Pg store (app_api / app_worker roles) + RLS. Rolled
// back. Storage, embeddings and the chat model are fakes: this suite is about database and API isolation.
const reason = skipReason();
if (reason) {
  console.warn(reason);
  describe("tenant isolation (M4–M8) — API + Postgres RLS", () => {
    it.skip(reason, () => {});
  });
} else {
  defineM4M8IsolationSuite("API + Postgres RLS (dev, rolled back)", async () => {
    const db = await openRollbackDatabase();
    const s = await seedTwoCompanies(db.conn);
    // The assistant refuses unpriced models (no unmetered calls), so price the fake embedder for this run.
    await db.conn`insert into public.ai_model_prices
      (provider, model_id, input_usd_per_mtok, usd_zar_rate, source_note, effective_from)
      values ('voyage', 'fake-embed-1', 0.02, 18.5, 'M9 isolation test (rolled back)', now() - interval '1 day')`;
    const storage = new FakeDocumentStorage();
    const { app, tokenFor } = await buildTestApp(new PgDataStore(db.database), {
      knowledge: {
        store: new PgKnowledgeStore(db.database),
        storage,
        embedder: new FakeEmbedder(),
        minSimilarity: 0.3,
      },
      assistant: { store: new PgAssistantStore(db.database), provider: new FakeChatProvider() },
      requests: { store: new PgRequestStore(db.database) },
      usageStore: new PgUsageStore(db.database),
    });
    const worker = testWorker(new PgWorkerStore(db.database), storage);
    return {
      app,
      storage,
      async runWorker() {
        while ((await worker.tick()) !== null);
      },
      coA: s.coA,
      coB: s.coB,
      aAdmin: `Bearer ${await tokenFor(s.users.aAdmin)}`,
      aEmployee: `Bearer ${await tokenFor(s.users.aEmployee)}`,
      bAdmin: `Bearer ${await tokenFor(s.users.bAdmin)}`,
      bAdminEmail: s.users.bAdmin.email,
      teardown: () => db.rollback(),
    };
  });
}
