import { describe, it } from "vitest";
import { PgDataStore } from "../../apps/api/src/tenancy/pg-store";
import { PgKnowledgeStore, PgWorkerStore } from "../../apps/api/src/knowledge/pg-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { FakeDocumentStorage } from "../../apps/api/test/support/fake-knowledge";
import { testWorker, uploadSyntheticPolicy } from "../../apps/api/test/support/knowledge-flow";
import {
  openRollbackDatabase,
  seedTwoCompanies,
  skipReason,
} from "../../apps/api/test/integration/db-support";
import { defineM3IsolationSuite } from "./m3-isolation.suite";

// Full stack on the dev database: API middleware + Pg stores (app_api / app_worker roles) + RLS. Rolled back.
// Storage is in memory: this suite is about database and API isolation, not Supabase Storage.
const reason = skipReason();
if (reason) {
  console.warn(reason);
  describe("tenant isolation (M3 knowledge) — API + Postgres RLS", () => {
    it.skip(reason, () => {});
  });
} else {
  defineM3IsolationSuite("API + Postgres RLS (dev, rolled back)", async () => {
    const db = await openRollbackDatabase();
    const s = await seedTwoCompanies(db.conn);
    const storage = new FakeDocumentStorage();
    const { app, tokenFor } = await buildTestApp(new PgDataStore(db.database), {
      knowledge: { store: new PgKnowledgeStore(db.database), storage },
    });
    const title = `IT Bravo leave policy ${s.coB.slug}`;
    const bDocumentId = await uploadSyntheticPolicy(
      app,
      `Bearer ${await tokenFor(s.users.bAdmin)}`,
      storage,
      title,
    );
    const outcome = await testWorker(new PgWorkerStore(db.database), storage).tick();
    if (outcome !== "activated") throw new Error(`worker outcome: ${outcome}`);
    return {
      app,
      aAdmin: `Bearer ${await tokenFor(s.users.aAdmin)}`,
      coA: s.coA,
      coB: s.coB,
      bDocumentId,
      bDocumentTitle: title,
      async inspectB() {
        // Read as the owner, outside any API context.
        const [d] = await db.conn<{ title: string; status: string }[]>`
          select title, status from public.knowledge_documents where id = ${bDocumentId}`;
        const [c] = await db.conn<{ n: number }[]>`
          select count(*)::int as n from public.document_chunks where document_id = ${bDocumentId}`;
        const [n] = await db.conn<{ n: number }[]>`
          select count(*)::int as n from public.knowledge_documents where company_id = ${s.coB.id}`;
        return { title: d!.title, status: d!.status, chunkCount: c!.n, documentCount: n!.n };
      },
      teardown: () => db.rollback(),
    };
  });
}
