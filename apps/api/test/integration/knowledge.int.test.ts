import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { documentUploadResponseSchema } from "@owentech/shared";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgDataStore } from "../../src/tenancy/pg-store";
import { PgKnowledgeStore, PgWorkerStore } from "../../src/knowledge/pg-store";
import { buildTestApp } from "../support/harness";
import { FakeDocumentStorage } from "../support/fake-knowledge";
import { testWorker, uploadSyntheticPolicy } from "../support/knowledge-flow";
import { makePdf, policySentences } from "../support/document-fixtures";

/**
 * M3 database rules tested directly in Postgres (dev project, one transaction, rolled back): RLS on
 * knowledge_documents / document_chunks / jobs for both runtime roles, column grants, the status guard,
 * job claiming, the storage path check and the private bucket. Then the full API + worker flow on Postgres.
 */
const reason = skipReason();
if (reason) console.warn(reason);

const TABLES = ["knowledge_documents", "document_chunks", "jobs"] as const;

describe.skipIf(!!reason)("M3 knowledge base on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  const docA = randomUUID();
  const docB = randomUUID();
  const path = (companyId: string, id: string) =>
    `${companyId}/${id}/v1/${randomBytes(16).toString("hex")}.pdf`;

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    for (const [id, co] of [
      [docA, s.coA.id],
      [docB, s.coB.id],
    ] as const) {
      await db.conn`insert into public.knowledge_documents
        (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
         original_file_name, file_size_bytes)
        values (${id}, ${co}, ${id}, 'IT policy', 'leave_policy', 1, 'active', ${path(co, id)}, 'application/pdf',
                'p.pdf', 100)`;
      await db.conn`insert into public.document_chunks (company_id, document_id, chunk_index, content_text, token_count)
        values (${co}, ${id}, 0, 'Synthetic chunk text.', 5)`;
      // run_after far in the past so these are claimed before anything else on the dev database.
      await db.conn`insert into public.jobs (company_id, type, idempotency_key, payload_json, run_after)
        values (${co}, 'document.ingest', ${`document.ingest:${id}`}, ${JSON.stringify({ documentId: id })}::jsonb, '2000-01-01')`;
    }
  }, 60_000);

  afterAll(async () => {
    await db?.rollback();
  });

  const asWorker = async (companyId: string | null) => {
    await db.conn`set local role app_worker`;
    await db.conn`select set_config('app.company_id', ${companyId ?? ""}, true), set_config('app.user_id', '', true)`;
  };
  const countAs = async (table: string) =>
    (await db.conn.unsafe<{ n: number }[]>(`select count(*)::int as n from public.${table}`))[0]!.n;
  const countFor = async (table: string, companyId: string) =>
    (
      await db.conn.unsafe<{ n: number }[]>(
        `select count(*)::int as n from public.${table} where company_id = $1`,
        [companyId],
      )
    )[0]!.n;

  describe("roles and privileges", () => {
    it("app_worker cannot log in, bypass RLS or own tables; the API login may become it", async () => {
      const [r] = await db.conn<
        {
          rolsuper: boolean;
          rolbypassrls: boolean;
          rolcanlogin: boolean;
          owned: number;
          login_member: boolean;
        }[]
      >`
        select r.rolsuper, r.rolbypassrls, r.rolcanlogin,
               (select count(*)::int from pg_class c where c.relowner = r.oid) as owned,
               pg_has_role('app_api_login', 'app_worker', 'member') as login_member
        from pg_roles r where r.rolname = 'app_worker'`;
      expect(r).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: false,
        owned: 0,
        login_member: true,
      });
    });

    it("Supabase's browser roles have no access to the new tables", async () => {
      for (const role of ["anon", "authenticated"]) {
        for (const table of TABLES) {
          const [p] = await db.conn<{ any: boolean }[]>`
            select has_table_privilege(${role}, ${`public.${table}`}, 'select,insert,update,delete') as any`;
          expect(p!.any, `${role} on ${table}`).toBe(false);
        }
      }
    });

    it("RLS is enabled and forced on all three tables", async () => {
      const rows = await db.conn<{ relname: string; on: boolean; forced: boolean }[]>`
        select relname, relrowsecurity as on, relforcerowsecurity as forced from pg_class
        where relnamespace = 'public'::regnamespace and relname in ('knowledge_documents', 'document_chunks', 'jobs')`;
      expect(rows).toHaveLength(3);
      for (const r of rows) expect([r.on, r.forced]).toEqual([true, true]);
    });

    it("only app_worker may call app.claim_next_job", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return db.conn`select * from app.claim_next_job('x', array['document.ingest'], 60)`;
      });
      expect(res).toEqual({ ok: false, code: "42501" });
    });
  });

  describe("RLS: each role sees only the current company", () => {
    it.each(TABLES)("app_api in A sees only A's %s", async (table) => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return [await countAs(table), await countFor(table, s.coB.id)];
      });
      expect(res.ok && res.value[0]).toBeGreaterThanOrEqual(1);
      expect(res.ok && res.value[1]).toBe(0);
    });

    it.each(TABLES)("app_worker in B sees only B's %s", async (table) => {
      const res = await db.attempt(async () => {
        await asWorker(s.coB.id);
        return [await countFor(table, s.coB.id), await countFor(table, s.coA.id)];
      });
      expect(res.ok && res.value).toEqual([1, 0]);
    });

    it.each(TABLES)("no company context → no %s rows (fail closed)", async (table) => {
      for (const as of [() => db.asApi(null, s.users.aAdmin.id), () => asWorker(null)]) {
        const res = await db.attempt(async () => {
          await as();
          return countAs(table);
        });
        expect(res).toEqual({ ok: true, value: 0 });
      }
    });
  });

  describe("write rules", () => {
    const newDocValues = (companyId: string, uploadedBy: string, status = "uploading") => {
      const id = randomUUID();
      return db.conn`insert into public.knowledge_documents
        (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
         original_file_name, file_size_bytes, uploaded_by)
        values (${id}, ${companyId}, ${id}, 'Planted', 'other', 1, ${status}, ${path(companyId, id)},
                'application/pdf', 'x.pdf', 10, ${uploadedBy})`;
    };

    it("app_api can create an `uploading` document in its own company only", async () => {
      const own = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return newDocValues(s.coA.id, s.users.aAdmin.id);
      });
      expect(own.ok).toBe(true);
      const other = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return newDocValues(s.coB.id, s.users.aAdmin.id);
      });
      expect(other).toEqual({ ok: false, code: "42501" });
      const active = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return newDocValues(s.coA.id, s.users.aAdmin.id, "active");
      });
      expect(active).toEqual({ ok: false, code: "42501" });
    });

    it("app_api cannot write chunks, set worker-only columns or make a document active", async () => {
      const chunk = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return db.conn`insert into public.document_chunks (company_id, document_id, chunk_index, content_text, token_count)
          values (${s.coA.id}, ${docA}, 99, 'planted', 1)`;
      });
      expect(chunk).toEqual({ ok: false, code: "42501" });
      const sha = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return db.conn`update public.knowledge_documents set sha256 = ${"a".repeat(64)} where id = ${docA}`;
      });
      expect(sha).toEqual({ ok: false, code: "42501" });
      const processing = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return db.conn`update public.knowledge_documents set status = 'processing' where id = ${docA}`;
      });
      expect(processing).toEqual({ ok: false, code: "OTKD2" });
    });

    it("app_api updates to another company's document affect 0 rows", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return (await db.conn`update public.knowledge_documents set title = 'Pwned' where id = ${docB}`)
          .count;
      });
      expect(res).toEqual({ ok: true, value: 0 });
      const del = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        return (await db.conn`delete from public.document_chunks where document_id = ${docB}`).count;
      });
      expect(del).toEqual({ ok: true, value: 0 });
    });

    it("app_worker cannot create documents or write chunks into another company", async () => {
      const doc = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return newDocValues(s.coA.id, s.users.aAdmin.id);
      });
      expect(doc).toEqual({ ok: false, code: "42501" });
      const otherCompany = await db.attempt(async () => {
        await asWorker(s.coB.id);
        return db.conn`insert into public.document_chunks (company_id, document_id, chunk_index, content_text, token_count)
          values (${s.coA.id}, ${docA}, 99, 'planted', 1)`;
      });
      expect(otherCompany).toEqual({ ok: false, code: "42501" });
      const crossDocument = await db.attempt(async () => {
        await asWorker(s.coB.id);
        return db.conn`insert into public.document_chunks (company_id, document_id, chunk_index, content_text, token_count)
          values (${s.coB.id}, ${docA}, 99, 'planted', 1)`;
      });
      expect(crossDocument.ok).toBe(false); // composite FK: B's chunk can't point at A's document
    });

    it("the status guard blocks worker shortcuts (queued → active) and leaving `archived`", async () => {
      const id = randomUUID();
      await db.conn`insert into public.knowledge_documents
        (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
         original_file_name, file_size_bytes)
        values (${id}, ${s.coA.id}, ${id}, 'Queued', 'other', 1, 'queued', ${path(s.coA.id, id)}, 'application/pdf', 'q.pdf', 10)`;
      const shortcut = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return db.conn`update public.knowledge_documents set status = 'active' where id = ${id}`;
      });
      expect(shortcut).toEqual({ ok: false, code: "OTKD2" });
      await db.conn`update public.knowledge_documents set status = 'archived' where id = ${id}`;
      const revive = await db.attempt(
        () => db.conn`update public.knowledge_documents set status = 'queued' where id = ${id}`,
      );
      expect(revive).toEqual({ ok: false, code: "OTKD2" });
    });

    it("storage paths must name the row's own company and document", async () => {
      const id = randomUUID();
      const res = await db.attempt(
        () => db.conn`insert into public.knowledge_documents
          (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
           original_file_name, file_size_bytes)
          values (${id}, ${s.coA.id}, ${id}, 'Bad path', 'other', 1, 'uploading', ${path(s.coB.id, id)},
                  'application/pdf', 'x.pdf', 10)`,
      );
      expect(res).toEqual({ ok: false, code: "23514" });
    });

    it("only one active version per document group", async () => {
      const id = randomUUID();
      const res = await db.attempt(
        () => db.conn`insert into public.knowledge_documents
          (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
           original_file_name, file_size_bytes)
          values (${id}, ${s.coA.id}, ${docA}, 'Second active', 'other', 2, 'active', ${path(s.coA.id, id)},
                  'application/pdf', 'x.pdf', 10)`,
      );
      expect(res).toEqual({ ok: false, code: "23505" });
    });

    it("worker audit rows: own company with no actor only", async () => {
      const ok = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return db.conn`insert into public.audit_events (company_id, actor_user_id, action) values (${s.coA.id}, null, 'document.activated')`;
      });
      expect(ok.ok).toBe(true);
      const other = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return db.conn`insert into public.audit_events (company_id, actor_user_id, action) values (${s.coB.id}, null, 'document.activated')`;
      });
      expect(other).toEqual({ ok: false, code: "42501" });
      const impersonate = await db.attempt(async () => {
        await asWorker(s.coA.id);
        return db.conn`insert into public.audit_events (company_id, actor_user_id, action)
          values (${s.coA.id}, ${s.users.aAdmin.id}, 'document.activated')`;
      });
      expect(impersonate).toEqual({ ok: false, code: "42501" });
    });
  });

  describe("job claiming", () => {
    it("returns the oldest runnable job with its company, and skips suspended companies", async () => {
      const res = await db.attempt(async () => {
        await db.conn`update public.companies set status = 'suspended' where id = ${s.coA.id}`;
        await asWorker(null);
        return db.conn<{ job_company_id: string; job_attempts: number; job_exhausted: boolean }[]>`
          select job_company_id, job_attempts, job_exhausted from app.claim_next_job('it-worker', array['document.ingest'], 60)`;
      });
      expect(res.ok && res.value[0]).toMatchObject({
        job_company_id: s.coB.id,
        job_attempts: 1,
        job_exhausted: false,
      });
    });

    it("rejects an invalid lease", async () => {
      const res = await db.attempt(async () => {
        await asWorker(null);
        return db.conn`select * from app.claim_next_job('it-worker', array['document.ingest'], 5)`;
      });
      expect(res).toEqual({ ok: false, code: "22023" });
    });
  });

  describe("private storage bucket", () => {
    it("exists, is private and enforces the size cap and MIME allowlist", async () => {
      const [b] = await db.conn<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }[]>`
        select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'hr-knowledge-private'`;
      expect({ ...b, file_size_limit: Number(b!.file_size_limit) }).toEqual({
        public: false,
        file_size_limit: 10485760,
        allowed_mime_types: [
          "application/pdf",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ],
      });
    });
  });

  describe("API + worker flow on Postgres", () => {
    it("upload → ingest → active; new version supersedes; archive clears chunks", async () => {
      const storage = new FakeDocumentStorage();
      const { app, tokenFor } = await buildTestApp(new PgDataStore(db.database), {
        knowledge: { store: new PgKnowledgeStore(db.database), storage },
      });
      const worker = testWorker(new PgWorkerStore(db.database), storage);
      const auth = `Bearer ${await tokenFor(s.users.aAdmin)}`;

      // Drain the seeded jobs first (they point at seeded active documents: the worker cancels them).
      while ((await worker.tick()) !== null) {
        /* drain */
      }

      const v1 = await uploadSyntheticPolicy(app, auth, storage, "IT leave policy");
      expect(await worker.tick()).toBe("activated");
      const got = await request(app).get(`/api/v1/knowledge/documents/${v1}`).set("Authorization", auth);
      expect(got.body).toMatchObject({ status: "active", pageCount: 1 });
      expect(got.body.chunkCount).toBeGreaterThan(0);

      const created = await request(app)
        .post(`/api/v1/knowledge/documents/${v1}/versions`)
        .set("Authorization", auth)
        .send({ fileName: "v2.pdf", mimeType: "application/pdf", sizeBytes: 4096 });
      expect(created.status).toBe(201);
      const { document: v2, upload } = documentUploadResponseSchema.parse(created.body);
      storage.put(upload.path, await makePdf([[{ text: "Leave Policy v2", size: 18 }, policySentences(4)]]));
      expect(
        (await request(app).post(`/api/v1/knowledge/documents/${v2.id}/ingest`).set("Authorization", auth))
          .status,
      ).toBe(202);
      expect(await worker.tick()).toBe("activated");

      const rows = await db.conn<{ id: string; status: string; chunks: number }[]>`
        select d.id, d.status, (select count(*)::int from public.document_chunks c where c.document_id = d.id) as chunks
        from public.knowledge_documents d where d.document_group_id = ${v1} order by d.version`;
      expect(rows.map((r) => [r.status, r.chunks > 0])).toEqual([
        ["archived", false],
        ["active", true],
      ]);

      expect(
        (await request(app).delete(`/api/v1/knowledge/documents/${v1}`).set("Authorization", auth)).status,
      ).toBe(204);
      const [left] = await db.conn<{ n: number }[]>`
        select count(*)::int as n from public.document_chunks c
        join public.knowledge_documents d on d.id = c.document_id where d.document_group_id = ${v1}`;
      expect(left!.n).toBe(0);
      const [audit] = await db.conn<{ n: number }[]>`
        select count(*)::int as n from public.audit_events
        where company_id = ${s.coA.id} and action in ('document.upload_created', 'document.activated', 'document.archived')`;
      expect(audit!.n).toBeGreaterThanOrEqual(4);
    }, 480_000); // ~20 API calls, each several round trips to the remote dev database
  });
});
