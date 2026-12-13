import { sql, type SQL } from "drizzle-orm";
import type { Database, Executor } from "../db/client";
import { withPublic, withTenant } from "../db/scoped";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import type { ModelPrice } from "../ai/pricing";
import type { TenantContext } from "../tenancy/types";
import type {
  AssistantScope,
  AssistantStore,
  CitationView,
  ConversationRecord,
  FeedbackRecord,
  MessageRecord,
} from "./types";

/**
 * Postgres store for the HR assistant (migration 0014, policy 0004). Runs as app_api through withTenant, so
 * RLS limits every statement to the caller's own conversations in their company; each statement ALSO filters
 * by company and user explicitly (defence in depth). Raw SQL throughout: app_api's INSERT/UPDATE grants are
 * column-scoped, which Drizzle's insert builder doesn't respect.
 */

/** The "one pending question per conversation" index → 409 CONVERSATION_BUSY; the rest as in M2. */
export function mapAssistantDbError(err: unknown): unknown {
  const e = err as {
    code?: string;
    constraint_name?: string;
    cause?: { code?: string; constraint_name?: string };
  };
  const code = e?.code ?? e?.cause?.code;
  const constraint = e?.constraint_name ?? e?.cause?.constraint_name;
  if (code === "23505" && constraint === "messages_one_pending_per_conversation") {
    return new AppError(
      "CONVERSATION_BUSY",
      "An answer is already being prepared in this conversation. Please wait.",
    );
  }
  return mapDbError(err);
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapAssistantDbError(err);
  }
}

async function rows<T>(tx: Executor, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  status: ConversationRecord["status"];
  last_message_at: Date | string;
  created_at: Date | string;
}

const asDate = (v: Date | string) => (v instanceof Date ? v : new Date(v));

function toConversation(r: ConversationRow): ConversationRecord {
  return {
    id: r.id,
    userId: r.user_id,
    title: r.title,
    status: r.status,
    lastMessageAt: asDate(r.last_message_at),
    createdAt: asDate(r.created_at),
  };
}

interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: string | null;
  role: MessageRecord["role"];
  content: string;
  client_message_id: string | null;
  reply_to_id: string | null;
  status: MessageRecord["status"];
  outcome: MessageRecord["outcome"];
  abstain_reason: MessageRecord["abstainReason"];
  suggest_hr_contact: boolean;
  model_id: string | null;
  route: MessageRecord["route"];
  route_reason: string | null;
  prompt_version: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  created_at: Date | string;
}

const num = (v: number | string | null) => (v === null ? null : Number(v));

function toMessage(r: MessageRow): MessageRecord {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    userId: r.user_id,
    role: r.role,
    content: r.content,
    clientMessageId: r.client_message_id,
    replyToId: r.reply_to_id,
    status: r.status,
    outcome: r.outcome,
    abstainReason: r.abstain_reason,
    suggestHrContact: r.suggest_hr_contact === true,
    modelId: r.model_id,
    route: r.route,
    routeReason: r.route_reason,
    promptVersion: r.prompt_version,
    inputTokens: num(r.input_tokens),
    outputTokens: num(r.output_tokens),
    latencyMs: num(r.latency_ms),
    createdAt: asDate(r.created_at),
  };
}

const CONVERSATION_COLUMNS = sql.raw("c.id, c.user_id, c.title, c.status, c.last_message_at, c.created_at");
const MESSAGE_COLUMNS = sql.raw(`m.id, m.conversation_id, m.user_id, m.role, m.content, m.client_message_id,
  m.reply_to_id, m.status, m.outcome, m.abstain_reason, m.suggest_hr_contact, m.model_id, m.route, m.route_reason,
  m.prompt_version, m.input_tokens, m.output_tokens, m.latency_ms, m.created_at`);

/** Messages in a conversation the current user owns (the join repeats RLS's ownership rule). */
function ownMessages(cid: string, uid: string): SQL {
  return sql`public.messages m
    join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
    where m.company_id = ${cid} and c.user_id = ${uid}`;
}

const uuidList = (ids: string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

function assistantScope(tx: Executor, ctx: TenantContext): AssistantScope {
  const cid = ctx.companyId;
  const uid = ctx.userId;

  async function oneMessage(where: SQL): Promise<MessageRecord | null> {
    const r = await rows<MessageRow>(
      tx,
      sql`select ${MESSAGE_COLUMNS} from ${ownMessages(cid, uid)} and ${where}`,
    );
    return r[0] ? toMessage(r[0]) : null;
  }

  async function oneConversation(id: string, lock = false): Promise<ConversationRecord | null> {
    const r = await rows<ConversationRow>(
      tx,
      sql`select ${CONVERSATION_COLUMNS} from public.conversations c
          where c.company_id = ${cid} and c.user_id = ${uid} and c.id = ${id}
          ${lock ? sql`for update` : sql``}`,
    );
    return r[0] ? toConversation(r[0]) : null;
  }

  return {
    ctx,

    getConversation: (id, opts) => oneConversation(id, opts?.lock),

    async listConversations({ status, before, limit }) {
      const r = await rows<ConversationRow>(
        tx,
        sql`select ${CONVERSATION_COLUMNS} from public.conversations c
            where c.company_id = ${cid} and c.user_id = ${uid} and c.status = ${status}
            ${before ? sql`and (c.last_message_at, c.id) < (${before.at.toISOString()}::timestamptz, ${before.id}::uuid)` : sql``}
            order by c.last_message_at desc, c.id desc
            limit ${limit}`,
      );
      return r.map(toConversation);
    },

    async insertConversation({ id, title }) {
      await tx.execute(sql`insert into public.conversations (id, company_id, user_id, title)
        values (${id}, ${cid}, ${uid}, ${title})`);
      const c = await oneConversation(id);
      if (!c) throw new Error("inserted conversation not visible");
      return c;
    },

    async setConversationStatus(id, status) {
      await tx.execute(sql`update public.conversations set status = ${status}
        where company_id = ${cid} and user_id = ${uid} and id = ${id}`);
      return oneConversation(id);
    },

    async touchConversation(id) {
      await tx.execute(sql`update public.conversations set last_message_at = now()
        where company_id = ${cid} and user_id = ${uid} and id = ${id}`);
      return oneConversation(id);
    },

    getUserMessageByClientId: (conversationId, clientMessageId) =>
      oneMessage(sql`m.conversation_id = ${conversationId} and m.role = 'user'
        and m.client_message_id = ${clientMessageId}`),

    async listPendingUserMessages(conversationId) {
      const r = await rows<MessageRow>(
        tx,
        sql`select ${MESSAGE_COLUMNS} from ${ownMessages(cid, uid)}
            and m.conversation_id = ${conversationId} and m.role = 'user' and m.status = 'pending'`,
      );
      return r.map(toMessage);
    },

    async insertUserMessage({ id, conversationId, content, clientMessageId }) {
      await tx.execute(sql`insert into public.messages
          (id, company_id, conversation_id, user_id, role, content, client_message_id, status)
        values (${id}, ${cid}, ${conversationId}, ${uid}, 'user', ${content}, ${clientMessageId}, 'pending')`);
      const m = await oneMessage(sql`m.id = ${id}`);
      if (!m) throw new Error("inserted message not visible");
      return m;
    },

    async setUserMessageStatus(id, status) {
      await tx.execute(sql`update public.messages set status = ${status}
        where company_id = ${cid} and id = ${id} and role = 'user' and user_id = ${uid}`);
      return oneMessage(sql`m.id = ${id}`);
    },

    getReplyTo: (userMessageId) => oneMessage(sql`m.reply_to_id = ${userMessageId}`),

    getMessage: (id) => oneMessage(sql`m.id = ${id}`),

    async listMessages(conversationId, opts) {
      const r = await rows<MessageRow>(
        tx,
        sql`select * from (
              select ${MESSAGE_COLUMNS} from ${ownMessages(cid, uid)} and m.conversation_id = ${conversationId}
              order by m.created_at desc, (m.role = 'assistant') desc, m.id desc
              limit ${opts?.last ?? 10_000}
            ) recent
            order by created_at, (role = 'assistant'), id`,
      );
      return r.map(toMessage);
    },

    async insertAssistantMessage(m) {
      await tx.execute(sql`insert into public.messages
          (id, company_id, conversation_id, user_id, role, content, reply_to_id, status, outcome, abstain_reason,
           suggest_hr_contact, model_id, route, route_reason, prompt_version, input_tokens, output_tokens,
           latency_ms)
        values (${m.id}, ${cid}, ${m.conversationId}, null, 'assistant', ${m.content}, ${m.replyToId}, 'complete',
                ${m.outcome}, ${m.abstainReason}, ${m.suggestHrContact}, ${m.modelId}, ${m.route}, ${m.routeReason},
                ${m.promptVersion}, ${m.inputTokens}, ${m.outputTokens}, ${m.latencyMs})`);
      const saved = await oneMessage(sql`m.id = ${m.id}`);
      if (!saved) throw new Error("inserted message not visible");
      return saved;
    },

    async insertCitations(messageId, citations) {
      if (citations.length === 0) return;
      const values = sql.join(
        citations.map(
          (c) =>
            sql`(${cid}, ${messageId}, ${c.documentId}, ${c.documentVersion}, ${c.chunkId}, ${c.label},
                 ${c.sectionTitle}, ${c.pageNumber}, ${c.snippet})`,
        ),
        sql`, `,
      );
      await tx.execute(sql`insert into public.message_citations
          (company_id, message_id, document_id, document_version, chunk_id, citation_label, section_title,
           page_number, snippet)
        values ${values}`);
    },

    async listCitations(messageIds) {
      if (messageIds.length === 0) return [];
      const r = await rows<{
        message_id: string;
        citation_label: string;
        document_id: string;
        document_version: number;
        chunk_id: string;
        section_title: string | null;
        page_number: number | null;
        snippet: string;
        title: string;
        doc_status: string;
      }>(
        tx,
        sql`select mc.message_id, mc.citation_label, mc.document_id, mc.document_version, mc.chunk_id,
                   mc.section_title, mc.page_number, mc.snippet, d.title, d.status as doc_status
            from public.message_citations mc
            join public.messages m on m.company_id = mc.company_id and m.id = mc.message_id
            join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
            join public.knowledge_documents d on d.company_id = mc.company_id and d.id = mc.document_id
            where mc.company_id = ${cid} and c.user_id = ${uid} and mc.message_id = any(${uuidList(messageIds)})
            order by mc.message_id, mc.citation_label`,
      );
      return r.map((x): CitationView => ({
        messageId: x.message_id,
        label: x.citation_label,
        documentId: x.document_id,
        documentVersion: Number(x.document_version),
        chunkId: x.chunk_id,
        sectionTitle: x.section_title,
        pageNumber: x.page_number === null ? null : Number(x.page_number),
        snippet: x.snippet,
        documentTitle: x.title,
        fromEarlierVersion: x.doc_status !== "active",
      }));
    },

    async listFeedback(messageIds) {
      if (messageIds.length === 0) return [];
      const r = await rows<{
        message_id: string;
        rating: FeedbackRecord["rating"];
        reason: FeedbackRecord["reason"];
      }>(
        tx,
        sql`select message_id, rating, reason from public.message_feedback
            where company_id = ${cid} and user_id = ${uid} and message_id = any(${uuidList(messageIds)})`,
      );
      return r.map((x) => ({ messageId: x.message_id, rating: x.rating, reason: x.reason }));
    },

    async upsertFeedback(f) {
      // No ON CONFLICT DO UPDATE: it needs SELECT/UPDATE on the arbiter row under RLS in one statement, so update
      // first and insert only when there was nothing to update (the row is locked by the update).
      const updated = await rows<{ message_id: string }>(
        tx,
        sql`update public.message_feedback set rating = ${f.rating}, reason = ${f.reason}
            where company_id = ${cid} and user_id = ${uid} and message_id = ${f.messageId}
            returning message_id`,
      );
      if (updated.length === 0) {
        await tx.execute(sql`insert into public.message_feedback (message_id, company_id, user_id, rating, reason)
          values (${f.messageId}, ${cid}, ${uid}, ${f.rating}, ${f.reason})`);
      }
      return { ...f };
    },

    async recordUsage(e) {
      await tx.execute(sql`insert into public.usage_events
          (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, output_tokens,
           cache_read_tokens, cache_write_tokens, estimated_cost_usd, estimated_cost_zar, latency_ms, outcome,
           idempotency_key)
        values (${cid}, ${uid}, ${e.eventType}, ${e.provider}, ${e.modelId}, ${e.priceId}, ${e.inputTokens},
                ${e.outputTokens}, ${e.cacheReadTokens}, ${e.cacheWriteTokens}, ${e.costUsd}::numeric,
                ${e.costZar}::numeric, ${e.latencyMs}, ${e.outcome}, ${e.idempotencyKey})`);
    },

    async listActivePrices(provider, at) {
      const r = await rows<{
        id: string;
        provider: ModelPrice["provider"];
        model_id: string;
        input_usd_per_mtok: string;
        output_usd_per_mtok: string;
        cache_read_usd_per_mtok: string;
        cache_write_usd_per_mtok: string;
        usd_zar_rate: string;
      }>(
        tx,
        sql`select distinct on (model_id) id, provider, model_id, input_usd_per_mtok::text as input_usd_per_mtok,
                   output_usd_per_mtok::text as output_usd_per_mtok,
                   cache_read_usd_per_mtok::text as cache_read_usd_per_mtok,
                   cache_write_usd_per_mtok::text as cache_write_usd_per_mtok, usd_zar_rate::text as usd_zar_rate
            from public.ai_model_prices
            where provider = ${provider} and effective_from <= ${at.toISOString()}::timestamptz
              and (effective_to is null or effective_to > ${at.toISOString()}::timestamptz)
            order by model_id, effective_from desc`,
      );
      return r.map((x) => ({
        id: x.id,
        provider: x.provider,
        modelId: x.model_id,
        inputUsdPerMtok: x.input_usd_per_mtok,
        outputUsdPerMtok: x.output_usd_per_mtok,
        cacheReadUsdPerMtok: x.cache_read_usd_per_mtok,
        cacheWriteUsdPerMtok: x.cache_write_usd_per_mtok,
        usdZarRate: x.usd_zar_rate,
      }));
    },
  };
}

export class PgAssistantStore implements AssistantStore {
  constructor(private readonly database: Database) {}

  asTenant<T>(ctx: TenantContext, fn: (scope: AssistantScope) => Promise<T>): Promise<T> {
    return guard(withTenant(this.database, ctx, (tx) => fn(assistantScope(tx, ctx))));
  }
}

/** Startup check (plan §5): every configured model must have an active price row. Runs without a tenant. */
export async function missingPriceRows(
  database: Database,
  models: { provider: "anthropic" | "voyage"; modelId: string }[],
): Promise<string[]> {
  return withPublic(database, async (tx) => {
    const missing: string[] = [];
    for (const m of models) {
      const r = await rows<{ ok: boolean }>(
        tx,
        sql`select exists (select 1 from public.ai_model_prices
              where provider = ${m.provider} and model_id = ${m.modelId}
                and effective_from <= now() and (effective_to is null or effective_to > now())) as ok`,
      );
      if (r[0]?.ok !== true) missing.push(m.modelId);
    }
    return missing;
  });
}
