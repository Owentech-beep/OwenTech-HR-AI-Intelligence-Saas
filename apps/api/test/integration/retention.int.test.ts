import { randomUUID, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgRetentionStore } from "../../src/retention/pg-store";

/**
 * M9 conversation retention on Postgres (migration 0018, policy 0008), rolled back.
 *
 * Seeds conversations of different ages in two companies, then runs the worker function as app_worker:
 *   - expired conversations go, with their messages, citations and feedback, in both companies;
 *   - recent ones stay;
 *   - conversations linked to an HR request stay (by conversation link or by escalated answer only);
 *   - each company gets one audit row with counts only;
 *   - only app_worker may call it, and the retention months are range-checked.
 *
 * The function scans every company in the database. The whole run is rolled back, and the assertions only
 * look at the rows seeded here (the dev database has no conversations older than a few weeks).
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("M9 conversation retention on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  const ids = {
    docA: randomUUID(),
    chunkA: "",
    oldA: randomUUID(),
    oldB: randomUUID(),
    recentA: randomUUID(),
    linkedA: randomUUID(),
    sourceOnlyA: randomUUID(),
    oldAQuestion: randomUUID(),
    oldAAnswer: randomUUID(),
    sourceOnlyAnswer: randomUUID(),
  };
  let purged: Awaited<ReturnType<PgRetentionStore["purgeExpired"]>>;

  async function conversation(companyId: string, userId: string, id: string, monthsAgo: number) {
    await db.conn`insert into public.conversations (id, company_id, user_id, title, last_message_at, created_at)
      values (${id}, ${companyId}, ${userId}, 'IT retention', now() - make_interval(months => ${monthsAgo}),
              now() - make_interval(months => ${monthsAgo}))`;
  }
  /** A question and its answer; returns the answer's id. */
  async function exchange(
    companyId: string,
    userId: string,
    conversationId: string,
    opts: { questionId?: string; answerId?: string; abstained?: boolean } = {},
  ) {
    const q = opts.questionId ?? randomUUID();
    const a = opts.answerId ?? randomUUID();
    await db.conn`insert into public.messages (id, company_id, conversation_id, user_id, role, content, client_message_id)
      values (${q}, ${companyId}, ${conversationId}, ${userId}, 'user', 'How much leave do I get?', ${randomUUID()})`;
    await db.conn`insert into public.messages (id, company_id, conversation_id, role, content, reply_to_id, outcome, abstain_reason, route)
      values (${a}, ${companyId}, ${conversationId}, 'assistant', 'Fifteen days [S1].', ${q},
              ${opts.abstained ? "abstained" : "answered"}, ${opts.abstained ? "no_evidence" : null}, 'fast')`;
    return a;
  }
  const exists = async (
    table: "conversations" | "messages",
    column: "id" | "conversation_id",
    id: string,
  ) => {
    const [r] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from ${db.conn(`public.${table}`)} where ${db.conn(column)} = ${id}`;
    return r!.n;
  };

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    const a = s.coA.id;
    const b = s.coB.id;
    const emp = s.users.aEmployee.id;

    // A cited document for the old conversation's citation.
    const path = `${a}/${ids.docA}/v1/${randomBytes(16).toString("hex")}.pdf`;
    await db.conn`insert into public.knowledge_documents
      (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
       original_file_name, file_size_bytes)
      values (${ids.docA}, ${a}, ${ids.docA}, 'IT leave policy', 'leave_policy', 1, 'active', ${path},
              'application/pdf', 'p.pdf', 100)`;
    const [c] = await db.conn<{ id: string }[]>`insert into public.document_chunks
      (company_id, document_id, chunk_index, content_text, token_count) values
      (${a}, ${ids.docA}, 0, 'Fifteen days of annual leave.', 8) returning id`;
    ids.chunkA = c!.id;

    // Expired (13 months) with a citation and feedback.
    await conversation(a, emp, ids.oldA, 13);
    await exchange(a, emp, ids.oldA, { questionId: ids.oldAQuestion, answerId: ids.oldAAnswer });
    await db.conn`insert into public.message_citations
      (company_id, message_id, document_id, document_version, chunk_id, citation_label, snippet)
      values (${a}, ${ids.oldAAnswer}, ${ids.docA}, 1, ${ids.chunkA}, 'S1', 'Fifteen days of annual leave.')`;
    await db.conn`insert into public.message_feedback (message_id, company_id, user_id, rating)
      values (${ids.oldAAnswer}, ${a}, ${emp}, 'helpful')`;
    // Expired in Company B (14 months).
    await conversation(b, s.users.bAdmin.id, ids.oldB, 14);
    await exchange(b, s.users.bAdmin.id, ids.oldB);
    // Recent (11 months): stays.
    await conversation(a, emp, ids.recentA, 11);
    await exchange(a, emp, ids.recentA);
    // Expired but escalated: linked by conversation and answer.
    await conversation(a, emp, ids.linkedA, 20);
    const linkedAnswer = await exchange(a, emp, ids.linkedA, { abstained: true });
    await db.conn`insert into public.hr_requests
      (company_id, requester_user_id, subject, description, category, source, source_message_id, conversation_id)
      values (${a}, ${emp}, 'IT escalated', '', 'leave', 'assistant', ${linkedAnswer}, ${ids.linkedA})`;
    // Expired but escalated: linked by the answer only.
    await conversation(a, emp, ids.sourceOnlyA, 20);
    await exchange(a, emp, ids.sourceOnlyA, { answerId: ids.sourceOnlyAnswer, abstained: true });
    await db.conn`insert into public.hr_requests
      (company_id, requester_user_id, subject, description, category, source, source_message_id)
      values (${a}, ${emp}, 'IT escalated 2', '', 'leave', 'assistant', ${ids.sourceOnlyAnswer})`;

    purged = await new PgRetentionStore(db.database).purgeExpired(12, 1000);
  }, 300_000);

  afterAll(async () => {
    await db?.rollback();
  });

  it("deletes expired conversations in every company, with messages, citations and feedback", async () => {
    for (const id of [ids.oldA, ids.oldB]) {
      expect(await exists("conversations", "id", id)).toBe(0);
      expect(await exists("messages", "conversation_id", id)).toBe(0);
    }
    const [cit] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.message_citations where message_id = ${ids.oldAAnswer}`;
    const [fb] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.message_feedback where message_id = ${ids.oldAAnswer}`;
    expect([cit!.n, fb!.n]).toEqual([0, 0]);
    // The cited document is company knowledge, not chat: it stays.
    const [doc] = await db.conn<{ n: number }[]>`
      select count(*)::int as n from public.knowledge_documents where id = ${ids.docA}`;
    expect(doc!.n).toBe(1);
  });

  it("keeps recent conversations and conversations linked to an HR request", async () => {
    for (const id of [ids.recentA, ids.linkedA, ids.sourceOnlyA]) {
      expect(await exists("conversations", "id", id), id).toBe(1);
      expect(await exists("messages", "conversation_id", id), id).toBe(2);
    }
  });

  it("reports counts per company and writes one count-only audit row per company", async () => {
    const mine = purged.filter((p) => p.companyId === s.coA.id || p.companyId === s.coB.id);
    expect(mine).toEqual(
      expect.arrayContaining([
        { companyId: s.coA.id, conversations: 1, messages: 2 },
        { companyId: s.coB.id, conversations: 1, messages: 2 },
      ]),
    );
    const audit = await db.conn<
      { company_id: string; actor_user_id: string | null; metadata_json: unknown }[]
    >`
      select company_id, actor_user_id, metadata_json from public.audit_events
      where action = 'assistant.conversations_expired' and company_id in (${s.coA.id}, ${s.coB.id})
      order by company_id`;
    expect(audit).toHaveLength(2);
    for (const row of audit) {
      expect(row.actor_user_id).toBeNull();
      expect(row.metadata_json).toEqual({ conversations: 1, messages: 2, retentionMonths: 12 });
    }
  });

  it("a second run finds nothing more to delete for these companies", async () => {
    const again = await new PgRetentionStore(db.database).purgeExpired(12, 1000);
    expect(again.filter((p) => p.companyId === s.coA.id || p.companyId === s.coB.id)).toEqual([]);
  });

  it("refuses retention months outside 1..120", async () => {
    for (const months of [0, -1, 121]) {
      const res = await db.attempt(async () => {
        await db.conn`set local role app_worker`;
        return db.conn`select * from app.purge_expired_conversations(${months}::integer, 10)`;
      });
      expect(res, String(months)).toEqual({ ok: false, code: "22023" });
    }
  });

  it("only app_worker may run it: not the API role, not Supabase's browser roles", async () => {
    const asApi = await db.attempt(async () => {
      await db.asApi(s.coA.id, s.users.aAdmin.id);
      return db.conn`select * from app.purge_expired_conversations(12, 10)`;
    });
    expect(asApi).toEqual({ ok: false, code: "42501" });
    for (const role of ["anon", "authenticated", "app_api"]) {
      const [r] = await db.conn<{ ok: boolean }[]>`
        select has_function_privilege(${role}, 'app.purge_expired_conversations(integer, integer)', 'execute') as ok`;
      expect(r!.ok, role).toBe(false);
    }
    const [w] = await db.conn<{ ok: boolean }[]>`
      select has_function_privilege('app_worker', 'app.purge_expired_conversations(integer, integer)', 'execute') as ok`;
    expect(w!.ok).toBe(true);
  });
});
