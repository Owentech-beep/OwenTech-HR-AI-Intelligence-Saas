import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, seedTwoCompanies, skipReason, type RollbackDb, type Seed } from "./db-support";
import { PgAssistantStore } from "../../src/assistant/pg-store";
import type { TenantContext } from "../../src/tenancy/types";

/**
 * M5 database rules in Postgres (dev project, one transaction, rolled back): migration 0014 + policy 0004.
 *   - owner-only RLS on conversations, messages, citations and feedback: cross-tenant AND same-company other
 *     user (a company admin can't read an employee's chat);
 *   - grants: no deletes, message content immutable, usage_events append-only with a unique key;
 *   - integrity: composite foreign keys keep citations in the same company, one pending question per
 *     conversation, feedback only on assistant messages;
 *   - PgAssistantStore end to end.
 */
const reason = skipReason();
if (reason) console.warn(reason);

const CHAT_TABLES = ["conversations", "messages", "message_citations", "message_feedback"] as const;

describe.skipIf(!!reason)("M5 assistant on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let s: Seed;
  let store: PgAssistantStore;
  let ctxEmp: TenantContext;
  let ctxAdmin: TenantContext;
  const ids = {
    docA: randomUUID(),
    docB: randomUUID(),
    chunkA: "",
    chunkB: "",
    convEmp: randomUUID(),
    convAdmin: randomUUID(),
    convB: randomUUID(),
    qEmp: randomUUID(),
    aEmp: randomUUID(),
    haikuPrice: "",
  };

  async function seedDoc(companyId: string, id: string) {
    const path = `${companyId}/${id}/v1/${randomBytes(16).toString("hex")}.pdf`;
    await db.conn`insert into public.knowledge_documents
      (id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
       original_file_name, file_size_bytes)
      values (${id}, ${companyId}, ${id}, 'IT leave policy', 'leave_policy', 1, 'active', ${path},
              'application/pdf', 'p.pdf', 100)`;
    const [c] = await db.conn<{ id: string }[]>`insert into public.document_chunks
      (company_id, document_id, chunk_index, content_text, token_count) values
      (${companyId}, ${id}, 0, 'Fifteen days of annual leave.', 8) returning id`;
    return c!.id;
  }

  async function seedConversation(companyId: string, userId: string, id: string) {
    await db.conn`insert into public.conversations (id, company_id, user_id, title)
      values (${id}, ${companyId}, ${userId}, 'IT question')`;
  }

  beforeAll(async () => {
    db = await openRollbackDatabase();
    s = await seedTwoCompanies(db.conn);
    store = new PgAssistantStore(db.database);
    ctxEmp = {
      companyId: s.coA.id,
      userId: s.users.aEmployee.id,
      role: "employee",
      membershipId: s.memberships.aEmployee,
    };
    ctxAdmin = {
      companyId: s.coA.id,
      userId: s.users.aAdmin.id,
      role: "company_admin",
      membershipId: s.memberships.aAdmin,
    };

    ids.chunkA = await seedDoc(s.coA.id, ids.docA);
    ids.chunkB = await seedDoc(s.coB.id, ids.docB);
    await seedConversation(s.coA.id, s.users.aEmployee.id, ids.convEmp);
    await seedConversation(s.coA.id, s.users.aAdmin.id, ids.convAdmin);
    await seedConversation(s.coB.id, s.users.bAdmin.id, ids.convB);
    await db.conn`insert into public.messages (id, company_id, conversation_id, user_id, role, content, client_message_id, status)
      values (${ids.qEmp}, ${s.coA.id}, ${ids.convEmp}, ${s.users.aEmployee.id}, 'user', 'How much leave?', ${randomUUID()}, 'complete')`;
    await db.conn`insert into public.messages (id, company_id, conversation_id, role, content, reply_to_id, outcome, route)
      values (${ids.aEmp}, ${s.coA.id}, ${ids.convEmp}, 'assistant', 'Fifteen days [S1].', ${ids.qEmp}, 'answered', 'fast')`;
    await db.conn`insert into public.message_citations
      (company_id, message_id, document_id, document_version, chunk_id, citation_label, snippet)
      values (${s.coA.id}, ${ids.aEmp}, ${ids.docA}, 1, ${ids.chunkA}, 'S1', 'Fifteen days of annual leave.')`;
    await db.conn`insert into public.message_feedback (message_id, company_id, user_id, rating)
      values (${ids.aEmp}, ${s.coA.id}, ${s.users.aEmployee.id}, 'helpful')`;
    const [price] = await db.conn<{ id: string }[]>`select id from public.ai_model_prices
      where provider = 'anthropic' and model_id = 'claude-haiku-5-5' order by effective_from desc limit 1`;
    ids.haikuPrice = price!.id;
  });

  afterAll(async () => {
    await db?.rollback();
  });

  async function countAs(companyId: string | null, userId: string | null, table: string) {
    const res = await db.attempt(async () => {
      await db.asApi(companyId, userId);
      const [r] = await db.conn.unsafe<{ n: number }[]>(`select count(*)::int as n from public.${table}`);
      return r!.n;
    });
    if (!res.ok) throw new Error(`count failed: ${res.code}`);
    return res.value;
  }

  describe("RLS: a conversation is visible only to its owner, in their company", () => {
    it("the owner sees their own rows", async () => {
      expect(await countAs(s.coA.id, s.users.aEmployee.id, "conversations")).toBe(1);
      expect(await countAs(s.coA.id, s.users.aEmployee.id, "messages")).toBe(2);
      expect(await countAs(s.coA.id, s.users.aEmployee.id, "message_citations")).toBe(1);
      expect(await countAs(s.coA.id, s.users.aEmployee.id, "message_feedback")).toBe(1);
    });

    it("a company admin in the same company sees only their own conversation", async () => {
      expect(await countAs(s.coA.id, s.users.aAdmin.id, "conversations")).toBe(1);
      for (const t of ["messages", "message_citations", "message_feedback"]) {
        expect(await countAs(s.coA.id, s.users.aAdmin.id, t)).toBe(0);
      }
    });

    it("another company, the right user with the wrong company, and no context see nothing", async () => {
      for (const t of CHAT_TABLES) {
        expect(await countAs(s.coB.id, s.users.aEmployee.id, t), t).toBe(0);
        expect(await countAs(null, s.users.aEmployee.id, t), t).toBe(0);
        expect(await countAs(null, null, t), t).toBe(0);
      }
      expect(await countAs(s.coB.id, s.users.bAdmin.id, "conversations")).toBe(1);
    });

    it("can't write into someone else's conversation", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aAdmin.id);
        await db.conn`insert into public.messages (company_id, conversation_id, user_id, role, content, client_message_id)
          values (${s.coA.id}, ${ids.convEmp}, ${s.users.aAdmin.id}, 'user', 'hi', ${randomUUID()})`;
      });
      expect(res).toEqual({ ok: false, code: "42501" });
    });

    it("can't create a conversation for another company or user", async () => {
      for (const [cid, uid] of [
        [s.coB.id, s.users.aEmployee.id],
        [s.coA.id, s.users.aAdmin.id],
      ] as const) {
        const res = await db.attempt(async () => {
          await db.asApi(s.coA.id, s.users.aEmployee.id);
          await db.conn`insert into public.conversations (company_id, user_id, title) values (${cid}, ${uid}, 'x')`;
        });
        expect(res).toEqual({ ok: false, code: "42501" });
      }
    });
  });

  describe("grants", () => {
    const asEmp = (fn: () => Promise<unknown>) =>
      db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aEmployee.id);
        return fn();
      });

    it("nothing can be deleted", async () => {
      for (const t of [...CHAT_TABLES, "usage_events"]) {
        expect(await asEmp(() => db.conn.unsafe(`delete from public.${t}`)), t).toEqual({
          ok: false,
          code: "42501",
        });
      }
    });

    it("a message's content, outcome and tokens can't be changed", async () => {
      for (const col of ["content = 'x'", "outcome = 'abstained'", "input_tokens = 1", "user_id = null"]) {
        expect(await asEmp(() => db.conn.unsafe(`update public.messages set ${col}`)), col).toEqual({
          ok: false,
          code: "42501",
        });
      }
    });

    it("usage_events is append-only for the API and its key is unique per company", async () => {
      expect(await asEmp(() => db.conn`select * from public.usage_events`)).toEqual({
        ok: false,
        code: "42501",
      });
      expect(await asEmp(() => db.conn`update public.usage_events set input_tokens = 0`)).toEqual({
        ok: false,
        code: "42501",
      });
      const insert = (companyId: string, key: string) => db.conn`insert into public.usage_events
        (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens,
         estimated_cost_usd, estimated_cost_zar, idempotency_key)
        values (${companyId}, ${s.users.aEmployee.id}, 'chat_completion', 'anthropic', 'claude-haiku-5-5',
                ${ids.haikuPrice}, 10, 0.000001, 0.000017, ${key})`;
      const key = `chat:${randomUUID()}`;
      expect(
        await asEmp(async () => {
          await insert(s.coA.id, key);
          await insert(s.coA.id, key);
        }),
      ).toEqual({ ok: false, code: "23505" });
      expect(await asEmp(() => insert(s.coB.id, `chat:${randomUUID()}`))).toEqual({
        ok: false,
        code: "42501",
      });
      expect((await asEmp(() => insert(s.coA.id, `chat:${randomUUID()}`))).ok).toBe(true);
    });

    it("the price list is readable but not writable", async () => {
      expect((await asEmp(() => db.conn`select id from public.ai_model_prices`)).ok).toBe(true);
      expect(await asEmp(() => db.conn`update public.ai_model_prices set usd_zar_rate = 1`)).toEqual({
        ok: false,
        code: "42501",
      });
    });
  });

  describe("integrity", () => {
    it("a citation can't point at another company's document", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aEmployee.id);
        await db.conn`insert into public.message_citations
          (company_id, message_id, document_id, document_version, chunk_id, citation_label, snippet)
          values (${s.coA.id}, ${ids.aEmp}, ${ids.docB}, 1, ${ids.chunkB}, 'S2', 'x')`;
      });
      expect(res).toEqual({ ok: false, code: "23503" });
    });

    it("feedback is only allowed on assistant messages", async () => {
      const res = await db.attempt(async () => {
        await db.asApi(s.coA.id, s.users.aEmployee.id);
        await db.conn`insert into public.message_feedback (message_id, company_id, user_id, rating)
          values (${ids.qEmp}, ${s.coA.id}, ${s.users.aEmployee.id}, 'helpful')`;
      });
      expect(res).toEqual({ ok: false, code: "23514" });
    });
  });

  describe("PgAssistantStore", () => {
    it("runs a question through the store", async () => {
      const res = await db.attempt(() =>
        store.asTenant(ctxEmp, async (sc) => {
          const conv = await sc.insertConversation({ id: randomUUID(), title: "Store test" });
          const q = await sc.insertUserMessage({
            id: randomUUID(),
            conversationId: conv.id,
            content: "How much leave?",
            clientMessageId: randomUUID(),
          });
          const pending = (await sc.listPendingUserMessages(conv.id)).map((m) => m.id);
          const a = await sc.insertAssistantMessage({
            id: randomUUID(),
            conversationId: conv.id,
            replyToId: q.id,
            content: "Fifteen days [S1].",
            outcome: "answered",
            abstainReason: null,
            suggestHrContact: false,
            modelId: "claude-haiku-5-5",
            route: "fast",
            routeReason: null,
            promptVersion: "hr-assistant-v1",
            inputTokens: 1000,
            outputTokens: 100,
            latencyMs: 900,
          });
          await sc.insertCitations(a.id, [
            {
              label: "S1",
              documentId: ids.docA,
              documentVersion: 1,
              chunkId: ids.chunkA,
              sectionTitle: "Leave",
              pageNumber: 1,
              snippet: "Fifteen days of annual leave.",
            },
          ]);
          const completed = await sc.setUserMessageStatus(q.id, "complete");
          const touched = await sc.touchConversation(conv.id);
          await sc.upsertFeedback({ messageId: a.id, rating: "not_helpful", reason: "unclear" });
          await sc.upsertFeedback({ messageId: a.id, rating: "helpful", reason: null });
          await sc.recordUsage({
            eventType: "chat_completion",
            provider: "anthropic",
            modelId: "claude-haiku-5-5",
            priceId: ids.haikuPrice,
            inputTokens: 1000,
            outputTokens: 100,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: "0.000150",
            costZar: "0.002620",
            latencyMs: 900,
            outcome: "answered",
            idempotencyKey: `chat:${a.id}`,
          });
          const list = await sc.listConversations({ status: "active", before: null, limit: 10 });
          const cursor = list.find((c) => c.id === conv.id)!;
          return {
            q,
            a,
            pending,
            completed,
            touched,
            roles: (await sc.listMessages(conv.id)).map((m) => m.role),
            reply: await sc.getReplyTo(q.id),
            citations: await sc.listCitations([a.id]),
            feedback: await sc.listFeedback([a.id]),
            earlier: await sc.getMessage(ids.aEmp),
            listed: list.map((c) => c.id),
            after: (
              await sc.listConversations({
                status: "active",
                before: { at: cursor.lastMessageAt, id: cursor.id },
                limit: 10,
              })
            ).map((c) => c.id),
          };
        }),
      );
      if (!res.ok) throw new Error(`store flow failed: ${res.code}`);
      const v = res.value;
      expect(v.q.status).toBe("pending");
      expect(v.pending).toEqual([v.q.id]);
      expect(v.completed?.status).toBe("complete");
      expect(v.touched?.id).toBeDefined();
      expect(v.roles).toEqual(["user", "assistant"]);
      expect(v.reply).toMatchObject({ id: v.a.id, outcome: "answered", route: "fast", inputTokens: 1000 });
      expect(v.citations).toEqual([
        expect.objectContaining({ label: "S1", documentTitle: "IT leave policy", fromEarlierVersion: false }),
      ]);
      expect(v.feedback).toEqual([{ messageId: v.a.id, rating: "helpful", reason: null }]);
      expect(v.earlier).not.toBeNull(); // the employee's own earlier conversation
      expect(v.listed).toEqual(expect.arrayContaining([v.a.conversationId, ids.convEmp]));
      expect(v.listed).not.toContain(ids.convAdmin);
      expect(v.after).not.toContain(v.a.conversationId);
    });

    it("maps a second pending question in a conversation to CONVERSATION_BUSY", async () => {
      const res = await db.attempt(() =>
        store.asTenant(ctxEmp, async (sc) => {
          for (const content of ["a", "b"]) {
            await sc.insertUserMessage({
              id: randomUUID(),
              conversationId: ids.convEmp,
              content,
              clientMessageId: randomUUID(),
            });
          }
        }),
      );
      expect(res).toEqual({ ok: false, code: "CONVERSATION_BUSY" });
    });

    it("another user in the same company reaches none of it", async () => {
      const res = await db.attempt(() =>
        store.asTenant(ctxAdmin, async (sc) => ({
          conv: await sc.getConversation(ids.convEmp),
          msg: await sc.getMessage(ids.aEmp),
          reply: await sc.getReplyTo(ids.qEmp),
          messages: await sc.listMessages(ids.convEmp),
          citations: await sc.listCitations([ids.aEmp]),
          feedback: await sc.listFeedback([ids.aEmp]),
          status: await sc.setConversationStatus(ids.convEmp, "archived"),
        })),
      );
      expect(res).toEqual({
        ok: true,
        value: {
          conv: null,
          msg: null,
          reply: null,
          messages: [],
          citations: [],
          feedback: [],
          status: null,
        },
      });
    });

    it("lists the seeded prices in effect", async () => {
      const res = await db.attempt(() =>
        store.asTenant(ctxEmp, async (sc) => ({
          anthropic: (await sc.listActivePrices("anthropic", new Date())).map((p) => p.modelId).sort(),
          voyage: (await sc.listActivePrices("voyage", new Date())).map((p) => p.modelId),
          haiku: (await sc.listActivePrices("anthropic", new Date())).find(
            (p) => p.modelId === "claude-haiku-5-5",
          ),
        })),
      );
      if (!res.ok) throw new Error(res.code);
      expect(res.value.anthropic).toEqual(expect.arrayContaining(["claude-haiku-5-5", "claude-sonnet-5-5"]));
      expect(res.value.voyage).toContain("voyage-4-lite");
      expect(res.value.haiku).toMatchObject({
        inputUsdPerMtok: "0.100000",
        outputUsdPerMtok: "0.500000",
        usdZarRate: "17.4699",
      });
    });
  });
});
