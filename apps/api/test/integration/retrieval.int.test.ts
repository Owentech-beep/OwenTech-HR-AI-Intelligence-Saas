import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgKnowledgeStore, PgWorkerStore } from "../../src/knowledge/pg-store";
import type { ChunkSearch } from "../../src/knowledge/types";
import type { TenantContext } from "../../src/tenancy/types";
import { toPgVector } from "../../src/ai/embeddings";
import { FakeEmbedder, fakeVector } from "../support/fake-embedder";
import { FakeDocumentStorage } from "../support/fake-knowledge";
import { testWorker } from "../support/knowledge-flow";

/**
 * M4 retrieval and embedding rules on Postgres (dev project, one transaction, rolled back):
 *   - the hybrid search SQL as app_api: seeded cross-tenant COLLISION test (identical text and vectors in two
 *     companies), status / effective-date / category / missing-embedding filters, threshold, keyword match;
 *   - the M4 grants: only app_worker writes vectors, only for its company, only the vector columns;
 *   - the document.embed backfill job end to end through PgWorkerStore.
 */
const reason = skipReason();
if (reason) console.warn(reason);

const LEAVE = "Employees earn fifteen days of paid annual leave each year, requested through the HR portal.";
const HOURS = "Normal working hours are eight to five, Monday to Friday, with a lunch break.";
const TODAY = "2026-12-12";

describe.skipIf(!!reason)("M4 retrieval on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let store: PgKnowledgeStore;
  let ctxA: TenantContext;
  let ctxB: TenantContext;

  const path = (companyId: string, id: string) =>
    `${companyId}/${id}/v1/${randomBytes(16).toString("hex")}.pdf`;

  /** Inserts a document and its chunks as the table owner. `embed: false` leaves vectors empty. */
  async function seedDoc(
    companyId: string,
    opts: {
      status?: string;
      category?: string;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      texts?: string[];
      embed?: boolean;
      section?: string | null;
    } = {},
  ) {
    const id = randomUUID();
    await db.conn`insert into public.knowledge_documents
      (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
       original_file_name, file_size_bytes, effective_from, effective_to)
      values (${id}, ${companyId}, ${id}, 'IT policy', ${opts.category ?? "leave_policy"}, 1,
              ${opts.status ?? "active"}, ${path(companyId, id)}, 'application/pdf', 'p.pdf', 100,
              ${opts.effectiveFrom ?? null}::date, ${opts.effectiveTo ?? null}::date)`;
    const texts = opts.texts ?? [LEAVE, HOURS];
    for (const [i, text] of texts.entries()) {
      const embed = opts.embed ?? true;
      await db.conn`insert into public.document_chunks
        (company_id, document_id, chunk_index, content_text, token_count, section_title, page_number,
         embedding, embedding_model)
        values (${companyId}, ${id}, ${i}, ${text}, ${Math.ceil(text.length / 4)}, ${opts.section ?? null}, 1,
                ${embed ? toPgVector(fakeVector(text)) : null}::extensions.vector, ${embed ? "fake-embed-1" : null})`;
    }
    return id;
  }

  const query = (text: string, extra: Partial<ChunkSearch> = {}): ChunkSearch => ({
    vector: fakeVector(text),
    text,
    category: null,
    limit: 10,
    minSimilarity: 0.3,
    candidates: 40,
    today: TODAY,
    ...extra,
  });
  const searchAs = (ctx: TenantContext, q: ChunkSearch) => store.asTenant(ctx, (sc) => sc.searchChunks(q));

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    store = new PgKnowledgeStore(db.database);
    ctxA = {
      companyId: s.coA.id,
      userId: s.users.aAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.aAdmin,
    };
    ctxB = {
      companyId: s.coB.id,
      userId: s.users.bAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.bAdmin,
    };
  }, 60_000);

  afterAll(async () => {
    await db?.rollback();
  });

  describe("search SQL", () => {
    let docA: string;
    let docB: string;

    beforeAll(async () => {
      // Identical text AND identical vectors in both companies: only the tenant filter separates them.
      docA = await seedDoc(s.coA.id, { section: "Annual leave" });
      docB = await seedDoc(s.coB.id, { section: "Annual leave" });
    });

    it("collision test: each company sees only its own copy of identical passages", async () => {
      const a = await searchAs(ctxA, query("How many days of annual leave?"));
      const b = await searchAs(ctxB, query("How many days of annual leave?"));
      expect(a.length).toBeGreaterThan(0);
      expect(b.length).toBeGreaterThan(0);
      expect(a.every((h) => h.documentId === docA)).toBe(true);
      expect(b.every((h) => h.documentId === docB)).toBe(true);
      const bIds = new Set(b.map((h) => h.chunkId));
      expect(a.some((h) => bIds.has(h.chunkId))).toBe(false);
    });

    it("ranks the relevant passage first, with similarity, keyword match and section", async () => {
      const [top] = await searchAs(ctxA, query("How many days of paid annual leave?"));
      expect(top).toMatchObject({ documentId: docA, sectionTitle: "Annual leave", keywordMatch: true });
      expect(top!.text).toBe(LEAVE);
      expect(top!.similarity).toBeGreaterThan(0.3);
      expect(top!.similarity).toBeLessThanOrEqual(1.000001);
    });

    it("returns nothing below the threshold", async () => {
      expect(await searchAs(ctxA, query("Who won the rugby world cup final?"))).toEqual([]);
      expect(await searchAs(ctxA, query("annual leave", { minSimilarity: 0.999 }))).toEqual([]);
    });

    it("treats query punctuation and operators as plain words", async () => {
      for (const text of ["annual & | ! leave :*", "'; drop table x; --", "(((", "!!!", "<-> leave"]) {
        await expect(searchAs(ctxA, query(text, { minSimilarity: -1 }))).resolves.toBeDefined();
      }
    });

    it("respects limit and category", async () => {
      expect(await searchAs(ctxA, query("annual leave", { limit: 1, minSimilarity: -1 }))).toHaveLength(1);
      expect(await searchAs(ctxA, query("annual leave", { category: "code_of_conduct" }))).toEqual([]);
    });
  });

  describe("excluded documents", () => {
    it.each(["archived", "failed", "processing", "queued"])(
      "%s documents are never returned",
      async (status) => {
        // A fresh company-A document group with this status (the unique index allows one active per group).
        const id = await seedDoc(s.coA.id, {
          status,
          texts: ["Probation lasts three months for new starters."],
        });
        const hits = await searchAs(
          ctxA,
          query("How long is probation for new starters?", { minSimilarity: -1 }),
        );
        expect(hits.some((h) => h.documentId === id)).toBe(false);
      },
    );

    it("documents outside their effective dates are never returned", async () => {
      const future = await seedDoc(s.coA.id, {
        effectiveFrom: "2027-01-01",
        texts: ["Bereavement leave is five days."],
      });
      const expired = await seedDoc(s.coA.id, {
        effectiveTo: "2026-12-11",
        texts: ["Bereavement leave is two days."],
      });
      const current = await seedDoc(s.coA.id, {
        effectiveFrom: TODAY,
        effectiveTo: TODAY,
        texts: ["Bereavement leave is three days."],
      });
      const ids = (await searchAs(ctxA, query("bereavement leave days", { minSimilarity: -1 }))).map(
        (h) => h.documentId,
      );
      expect(ids).toContain(current);
      expect(ids).not.toContain(future);
      expect(ids).not.toContain(expired);
    });

    it("chunks without an embedding are never returned", async () => {
      const id = await seedDoc(s.coA.id, { embed: false, texts: ["Study leave is ten days for exams."] });
      const hits = await searchAs(ctxA, query("study leave for exams", { minSimilarity: -1 }));
      expect(hits.some((h) => h.documentId === id)).toBe(false);
    });
  });

  describe("grants (policy 0003)", () => {
    const vec = () => toPgVector(fakeVector("x"));

    it("app_api can read chunks but never write vectors", async () => {
      const r = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        await db.conn.unsafe(
          `update public.document_chunks set embedding = $1::extensions.vector, embedding_model = 'x'`,
          [vec()],
        );
      });
      expect(r).toEqual({ ok: false, code: "42501" });
    });

    it("app_worker can set vectors only on its own company's chunks, and no other column", async () => {
      const own = await db.attempt(async () => {
        await db.conn`set local role app_worker`;
        await db.conn`select set_config('app.company_id', ${s.coA.id}, true)`;
        const all = await db.conn.unsafe<{ company_id: string }[]>(
          `update public.document_chunks set embedding = $1::extensions.vector, embedding_model = 'x'
           returning company_id`,
          [vec()],
        );
        return all.map((r) => r.company_id);
      });
      expect(own.ok).toBe(true);
      if (own.ok) {
        expect(own.value.length).toBeGreaterThan(0);
        expect(own.value.every((c) => c === s.coA.id)).toBe(true);
      }

      const text = await db.attempt(async () => {
        await db.conn`set local role app_worker`;
        await db.conn`select set_config('app.company_id', ${s.coA.id}, true)`;
        await db.conn`update public.document_chunks set content_text = 'tampered'`;
      });
      expect(text).toEqual({ ok: false, code: "42501" });
    });

    it("an embedding and its model are always set together", async () => {
      const r = await db.attempt(async () => {
        await db.conn.unsafe(
          `update public.document_chunks set embedding_model = null where company_id = $1 and embedding is not null`,
          [s.coA.id],
        );
      });
      expect(r).toEqual({ ok: false, code: "23514" });
    });
  });

  describe("document.embed backfill job", () => {
    it("embeds an active document's chunks in place and leaves it active", async () => {
      const id = await seedDoc(s.coA.id, {
        embed: false,
        texts: ["Long service awards are given after ten years."],
      });
      await db.conn`insert into public.jobs (company_id, type, idempotency_key, payload_json, run_after)
        values (${s.coA.id}, 'document.embed', ${`document.embed:${id}:it`}, ${JSON.stringify({ documentId: id })}::jsonb,
                '2000-01-01')`;
      const embedder = new FakeEmbedder();
      const worker = testWorker(
        new PgWorkerStore(db.database),
        new FakeDocumentStorage(),
        "it-embed",
        embedder,
      );
      expect(await worker.tick()).toBe("embedded");

      const [row] = await db.conn<{ status: string; embedded: number; model: string }[]>`
        select d.status, count(c.embedding)::int as embedded, max(c.embedding_model) as model
        from public.knowledge_documents d join public.document_chunks c on c.document_id = d.id
        where d.id = ${id} group by d.status`;
      expect(row).toEqual({ status: "active", embedded: 1, model: "fake-embed-1" });

      const hits = await searchAs(ctxA, query("long service awards after ten years"));
      expect(hits[0]?.documentId).toBe(id);
    });
  });
});
