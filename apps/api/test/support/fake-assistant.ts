import { randomUUID } from "node:crypto";
import { mapAssistantDbError } from "../../src/assistant/pg-store";
import type {
  AssistantScope,
  AssistantStore,
  CitationView,
  ConversationRecord,
  FeedbackRecord,
  MessageRecord,
  NewCitation,
  UsageEventInput,
} from "../../src/assistant/types";
import {
  ChatProviderError,
  type ChatModelProvider,
  type ChatRequest,
  type ChatResult,
} from "../../src/ai/chat-provider";
import type { ModelPrice } from "../../src/ai/pricing";
import type { TenantContext } from "../../src/tenancy/types";
import type { FakeKnowledgeWorld } from "./fake-knowledge";

/**
 * In-memory assistant store for route tests. Mirrors what matters from migration 0014 and policy 0004: every
 * read and write is limited to the scope's company AND user (owner-only RLS), the partial unique index allows
 * one pending question per conversation, client message ids are unique per conversation, feedback is only on
 * assistant messages, and a thrown error rolls the "transaction" back.
 */
interface Conversation extends ConversationRecord {
  companyId: string;
}
interface Message extends MessageRecord {
  companyId: string;
}
interface Citation extends NewCitation {
  companyId: string;
  messageId: string;
}
interface Feedback extends FeedbackRecord {
  companyId: string;
  userId: string;
}
interface Usage extends UsageEventInput {
  companyId: string;
  userId: string;
}
interface State {
  conversations: Conversation[];
  messages: Message[];
  citations: Citation[];
  feedback: Feedback[];
  usage: Usage[];
}

const dbError = (code: string, constraint?: string) =>
  Object.assign(new Error(`db ${code}`), { code, constraint_name: constraint });

export const TEST_PRICES: ModelPrice[] = [
  {
    id: randomUUID(),
    provider: "anthropic",
    modelId: "claude-haiku-5-5",
    inputUsdPerMtok: "0.100000",
    outputUsdPerMtok: "0.500000",
    cacheReadUsdPerMtok: "0.010000",
    cacheWriteUsdPerMtok: "0.125000",
    usdZarRate: "17.4699",
  },
  {
    id: randomUUID(),
    provider: "anthropic",
    modelId: "claude-sonnet-5-5",
    inputUsdPerMtok: "2.000000",
    outputUsdPerMtok: "10.000000",
    cacheReadUsdPerMtok: "0.100000",
    cacheWriteUsdPerMtok: "2.500000",
    usdZarRate: "17.4699",
  },
  {
    id: randomUUID(),
    provider: "voyage",
    modelId: "fake-embed-1",
    inputUsdPerMtok: "0.020000",
    outputUsdPerMtok: "0.000000",
    cacheReadUsdPerMtok: "0.000000",
    cacheWriteUsdPerMtok: "0.000000",
    usdZarRate: "17.4699",
  },
];

export class FakeAssistantWorld {
  state: State = { conversations: [], messages: [], citations: [], feedback: [], usage: [] };
  prices: ModelPrice[] = [...TEST_PRICES];
  clock: () => Date = () => new Date();
  private last = 0;

  constructor(private readonly knowledge: FakeKnowledgeWorld) {}

  /** Strictly increasing timestamps (Postgres' now() differs between the API's transactions). */
  private stamp(): Date {
    const t = Math.max(this.clock().getTime(), this.last + 1);
    this.last = t;
    return new Date(t);
  }

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (err) {
      this.state = snapshot;
      throw mapAssistantDbError(err);
    }
  }

  store(): AssistantStore {
    return {
      asTenant: <T>(ctx: TenantContext, fn: (scope: AssistantScope) => Promise<T>) =>
        this.tx(() => fn(this.scope(ctx))),
    };
  }

  private scope(ctx: TenantContext): AssistantScope {
    const cid = ctx.companyId;
    const uid = ctx.userId;
    const strip = <T extends { companyId: string }>(r: T) => {
      const { companyId: _c, ...rest } = r;
      return structuredClone(rest);
    };
    const ownConv = (id: string) =>
      this.state.conversations.find((c) => c.companyId === cid && c.userId === uid && c.id === id);
    const ownMsgs = () =>
      this.state.messages.filter((m) => m.companyId === cid && !!ownConv(m.conversationId));
    const ownMsg = (id: string) => ownMsgs().find((m) => m.id === id);
    const sortMsgs = (a: Message, b: Message) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      Number(a.role === "assistant") - Number(b.role === "assistant") ||
      a.id.localeCompare(b.id);

    return {
      ctx,
      getConversation: async (id) => {
        const c = ownConv(id);
        return c ? (strip(c) as ConversationRecord) : null;
      },
      listConversations: async ({ status, before, limit }) =>
        this.state.conversations
          .filter((c) => c.companyId === cid && c.userId === uid && c.status === status)
          .filter(
            (c) =>
              !before ||
              c.lastMessageAt.getTime() < before.at.getTime() ||
              (c.lastMessageAt.getTime() === before.at.getTime() && c.id < before.id),
          )
          .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, limit)
          .map((c) => strip(c) as ConversationRecord),
      insertConversation: async ({ id, title }) => {
        if (title.length < 1 || title.length > 80) throw dbError("23514");
        const at = this.stamp();
        const c: Conversation = {
          id,
          companyId: cid,
          userId: uid,
          title,
          status: "active",
          lastMessageAt: at,
          createdAt: at,
        };
        this.state.conversations.push(c);
        return strip(c) as ConversationRecord;
      },
      setConversationStatus: async (id, status) => {
        const c = ownConv(id);
        if (!c) return null;
        c.status = status;
        return strip(c) as ConversationRecord;
      },
      touchConversation: async (id) => {
        const c = ownConv(id);
        if (!c) return null;
        c.lastMessageAt = this.stamp();
        return strip(c) as ConversationRecord;
      },
      getUserMessageByClientId: async (conversationId, clientMessageId) => {
        const m = ownMsgs().find(
          (x) =>
            x.conversationId === conversationId && x.role === "user" && x.clientMessageId === clientMessageId,
        );
        return m ? (strip(m) as MessageRecord) : null;
      },
      listPendingUserMessages: async (conversationId) =>
        ownMsgs()
          .filter((m) => m.conversationId === conversationId && m.role === "user" && m.status === "pending")
          .map((m) => strip(m) as MessageRecord),
      insertUserMessage: async ({ id, conversationId, content, clientMessageId }) => {
        if (!ownConv(conversationId)) throw dbError("42501"); // RLS with-check
        const all = this.state.messages.filter((m) => m.conversationId === conversationId);
        if (all.some((m) => m.clientMessageId === clientMessageId))
          throw dbError("23505", "messages_client_id_key");
        if (all.some((m) => m.status === "pending"))
          throw dbError("23505", "messages_one_pending_per_conversation");
        const m: Message = {
          id,
          companyId: cid,
          conversationId,
          userId: uid,
          role: "user",
          content,
          clientMessageId,
          replyToId: null,
          status: "pending",
          outcome: null,
          abstainReason: null,
          suggestHrContact: false,
          modelId: null,
          route: null,
          routeReason: null,
          promptVersion: null,
          inputTokens: null,
          outputTokens: null,
          latencyMs: null,
          createdAt: this.stamp(),
        };
        this.state.messages.push(m);
        return strip(m) as MessageRecord;
      },
      setUserMessageStatus: async (id, status) => {
        const m = ownMsg(id);
        if (!m || m.role !== "user" || m.userId !== uid) return null;
        if (
          status === "pending" &&
          this.state.messages.some(
            (x) => x.conversationId === m.conversationId && x.status === "pending" && x.id !== id,
          )
        ) {
          throw dbError("23505", "messages_one_pending_per_conversation");
        }
        m.status = status;
        return strip(m) as MessageRecord;
      },
      getReplyTo: async (userMessageId) => {
        const m = ownMsgs().find((x) => x.replyToId === userMessageId);
        return m ? (strip(m) as MessageRecord) : null;
      },
      getMessage: async (id) => {
        const m = ownMsg(id);
        return m ? (strip(m) as MessageRecord) : null;
      },
      listMessages: async (conversationId, opts) => {
        const all = ownMsgs()
          .filter((m) => m.conversationId === conversationId)
          .sort(sortMsgs);
        return all
          .slice(Math.max(0, all.length - (opts?.last ?? 10_000)))
          .map((m) => strip(m) as MessageRecord);
      },
      insertAssistantMessage: async (n) => {
        if (!ownConv(n.conversationId)) throw dbError("42501");
        const q = ownMsg(n.replyToId);
        if (!q || q.role !== "user") throw dbError("23503");
        if (this.state.messages.some((x) => x.replyToId === n.replyToId))
          throw dbError("23505", "messages_one_reply_per_question");
        if ((n.outcome === "abstained") !== (n.abstainReason !== null)) throw dbError("23514");
        const m: Message = {
          ...n,
          companyId: cid,
          userId: null,
          role: "assistant",
          clientMessageId: null,
          status: "complete",
          createdAt: this.stamp(),
        };
        this.state.messages.push(m);
        return strip(m) as MessageRecord;
      },
      insertCitations: async (messageId, citations) => {
        const m = ownMsg(messageId);
        if (!m || m.role !== "assistant") throw dbError("42501");
        for (const c of citations) {
          // Composite FK: the document must be in the same company.
          if (!this.knowledge.state.docs.some((d) => d.companyId === cid && d.id === c.documentId)) {
            throw dbError("23503");
          }
          if (c.snippet.length < 1 || c.snippet.length > 600) throw dbError("23514");
          this.state.citations.push({ ...c, companyId: cid, messageId });
        }
      },
      listCitations: async (messageIds) =>
        this.state.citations
          .filter((c) => c.companyId === cid && messageIds.includes(c.messageId) && !!ownMsg(c.messageId))
          .map((c): CitationView => {
            const doc = this.knowledge.state.docs.find((d) => d.companyId === cid && d.id === c.documentId)!;
            const { companyId: _c, ...rest } = c;
            return { ...rest, documentTitle: doc.title, fromEarlierVersion: doc.status !== "active" };
          }),
      listFeedback: async (messageIds) =>
        this.state.feedback
          .filter((f) => f.companyId === cid && f.userId === uid && messageIds.includes(f.messageId))
          .map((f) => ({ messageId: f.messageId, rating: f.rating, reason: f.reason })),
      upsertFeedback: async (f) => {
        const m = ownMsg(f.messageId);
        if (!m) throw dbError("42501");
        if (m.role !== "assistant") throw dbError("23514");
        if (f.reason && f.rating !== "not_helpful") throw dbError("23514");
        const existing = this.state.feedback.find((x) => x.companyId === cid && x.messageId === f.messageId);
        if (existing) {
          existing.rating = f.rating;
          existing.reason = f.reason;
        } else {
          this.state.feedback.push({ ...f, companyId: cid, userId: uid });
        }
        return { ...f };
      },
      recordUsage: async (e) => {
        if (this.state.usage.some((u) => u.companyId === cid && u.idempotencyKey === e.idempotencyKey)) {
          throw dbError("23505", "usage_events_idempotency_key");
        }
        if (!this.prices.some((p) => p.id === e.priceId)) throw dbError("23503");
        this.state.usage.push({ ...e, companyId: cid, userId: uid });
      },
      listActivePrices: async (provider) => this.prices.filter((p) => p.provider === provider),
    };
  }

  // ── Test helpers ──
  messagesIn(conversationId: string) {
    return this.state.messages.filter((m) => m.conversationId === conversationId);
  }
}

/** Scripted chat model. Each call takes the next queued response (default: a cited answer using S1). */
export type ScriptedReply =
  | { kind: "json"; value: unknown; model?: string; usage?: Partial<ChatResult["usage"][number]>[] }
  | { kind: "text"; text: string }
  | { kind: "refusal" }
  | { kind: "max_tokens" }
  | { kind: "error"; error: ChatProviderError };

export class FakeChatProvider implements ChatModelProvider {
  calls: ChatRequest[] = [];
  queue: ScriptedReply[] = [];
  /** Lets a test hold a call open (to exercise the busy lock). */
  gate: Promise<void> | null = null;

  reply(...replies: ScriptedReply[]) {
    this.queue.push(...replies);
    return this;
  }

  answer(answer: string, citations: string[], extra: Record<string, unknown> = {}) {
    return this.reply({
      kind: "json",
      value: {
        status: "answered",
        answer,
        citations,
        abstain_reason: null,
        suggest_hr_contact: false,
        ...extra,
      },
    });
  }

  async generateAnswer(request: ChatRequest): Promise<ChatResult> {
    this.calls.push(structuredClone(request));
    if (this.gate) await this.gate;
    const next = this.queue.shift() ?? {
      kind: "json" as const,
      value: {
        status: "answered",
        answer: "You get 15 days of annual leave [S1].",
        citations: ["S1"],
        abstain_reason: null,
        suggest_hr_contact: false,
      },
    };
    const base = (text: string, stop: ChatResult["stop"], model = request.model): ChatResult => ({
      stop,
      text,
      servedModel: model,
      usage: [{ model, inputTokens: 1200, outputTokens: 150, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      latencyMs: 42,
    });
    switch (next.kind) {
      case "error":
        throw next.error;
      case "refusal":
        return base("", "refusal");
      case "max_tokens":
        return base('{"status":"answ', "max_tokens");
      case "text":
        return base(next.text, "complete");
      case "json": {
        const r = base(JSON.stringify(next.value), "complete", next.model);
        if (next.usage) {
          r.usage = next.usage.map((u) => ({
            model: request.model,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            ...u,
          }));
        }
        return r;
      }
    }
  }
}
