import { randomUUID } from "node:crypto";
import {
  ABSTAIN_REASON_LABELS,
  CONVERSATION_TITLE_MAX,
  CONVERSATIONS_PAGE_SIZE,
  type AbstainReason,
  type ChatMessage,
  type ConversationDetail,
  type ConversationSummary,
  type CreateConversationRequest,
  type ListConversationsQuery,
  type ListConversationsResponse,
  type MessageFeedbackRequest,
  type MessageFeedbackResponse,
  type SendMessageRequest,
  type SendMessageResponse,
  type UpdateConversationRequest,
} from "@owentech/shared";
import { ChatProviderError, type ChatModelProvider, type ChatResult, type Effort } from "../ai/chat-provider";
import { validateCitations } from "../ai/citations";
import { costMicroUsd, toCost, type ModelPrice } from "../ai/pricing";
import { chooseRoute, type RouteDecision, type RoutingConfig } from "../ai/routing";
import {
  ANSWER_OUTPUT_SCHEMA,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  buildUserTurn,
  capHistory,
  parseModelAnswer,
} from "../ai/prompts/hr-assistant";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import type { KnowledgeService, QueryEmbeddingUsage } from "../knowledge/service";
import type { UsageGate } from "../usage/service";
import type { IncidentRecorder } from "../incidents/recorder";
import { saToday, snippetOf } from "../knowledge/service";
import type { ChunkHit } from "../knowledge/types";
import type { TenantContext } from "../tenancy/types";
import type {
  AssistantStore,
  CitationView,
  ConversationRecord,
  FeedbackRecord,
  MessageRecord,
  NewAssistantMessage,
  NewCitation,
  UsageEventInput,
} from "./types";

/**
 * The HR assistant (M5 plan §4.1). The answer pipeline, in order:
 *   1. (route) auth, tenant, `assistant.use`, plan feature, rate limits, question validation;
 *   2. idempotency on clientMessageId, one answer at a time per conversation;
 *   2b. (M7) the plan's monthly AI allowance: used up → 402 before any provider call;
 *   3. tenant-filtered retrieval (M4), metered;
 *   4. no passage above the threshold → abstain without calling Claude;
 *   5. versioned prompt with passages wrapped as data, history capped;
 *   6. fast/quality routing (logged and stored);
 *   7. Claude call with structured output;
 *   8. citation validation: invented or missing citations become abstentions;
 *   9. persist messages, citations and usage in one transaction after the call (none held open during it);
 *  10. (M7) check the 80%/100% usage warnings.
 * Questions, answers and document text are never logged.
 */
export interface AssistantConfig {
  fastModel: string;
  qualityModel: string;
  effortFast: Effort;
  effortQuality: Effort;
  maxTokensFast: number;
  maxTokensQuality: number;
  routing: RoutingConfig;
  /** Passages sent to the model (plan: 6). */
  maxPassages: number;
}

export interface AssistantServiceDeps {
  store: AssistantStore;
  knowledge: Pick<KnowledgeService, "retrieveWithUsage" | "embeddingModel">;
  /** Absent until ANTHROPIC_API_KEY is set: the assistant then reports itself unavailable (503). */
  provider?: ChatModelProvider;
  /** M7: plan feature and monthly allowance checks, and the usage warnings. */
  usage: UsageGate;
  /** M8: repeated provider failures alert OwenTech (5 in 10 minutes). */
  incidents?: IncidentRecorder;
  logger: Logger;
  config: AssistantConfig;
  now?: () => Date;
}

/** Follow-ups shorter than this many words are searched together with the previous question. */
const SHORT_FOLLOW_UP_WORDS = 6;
/** Recent messages loaded to build history (the prompt keeps at most 6 of them). */
const HISTORY_LOAD = 20;
const DETAIL_MESSAGE_CAP = 500;

const notFound = () => new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
const busy = () =>
  new AppError("CONVERSATION_BUSY", "An answer is already being prepared in this conversation. Please wait.");
const unavailable = () =>
  new AppError(
    "SERVICE_UNAVAILABLE",
    "The assistant isn't available yet. Please contact HR directly in the meantime.",
  );
const providerBusy = () =>
  new AppError("SERVICE_UNAVAILABLE", "The assistant is busy. Try again in a minute.");

/** The text stored for an abstention the server decides (the model's own words are not used). */
export function abstentionText(reason: AbstainReason): string {
  return `${ABSTAIN_REASON_LABELS[reason]} Please contact HR, who can help you with this.`;
}

export function conversationTitle(question: string | undefined): string {
  const t = (question ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "New conversation";
  if (t.length <= CONVERSATION_TITLE_MAX) return t;
  return `${t.slice(0, CONVERSATION_TITLE_MAX - 1).trimEnd()}…`;
}

function wordCount(text: string) {
  return text.split(/\s+/).filter(Boolean).length;
}

/** The text that is searched for a question: short follow-ups include the previous question (plan §4.1 step 4). */
export function retrievalTextFor(question: string, previousQuestion: string | undefined): string {
  return previousQuestion && wordCount(question) < SHORT_FOLLOW_UP_WORDS
    ? `${previousQuestion}\n${question}`
    : question;
}

// ── Cursor (opaque to clients) ───────────────────────────────────────────────

export function encodeCursor(c: ConversationRecord): string {
  return Buffer.from(JSON.stringify({ t: c.lastMessageAt.toISOString(), id: c.id })).toString("base64url");
}

function decodeCursor(cursor: string): { at: Date; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: unknown; id?: unknown };
    const at = new Date(String(v.t));
    const id = String(v.id);
    if (Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad cursor");
    return { at, id };
  } catch {
    throw new AppError("VALIDATION_FAILED", "The request did not pass validation.");
  }
}

// ── Mapping ──────────────────────────────────────────────────────────────────

export function toConversationSummary(c: ConversationRecord): ConversationSummary {
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    lastMessageAt: c.lastMessageAt.toISOString(),
    createdAt: c.createdAt.toISOString(),
  };
}

function toChatMessage(
  m: MessageRecord,
  citations: CitationView[] = [],
  feedback: FeedbackRecord | null = null,
): ChatMessage {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    clientMessageId: m.clientMessageId,
    replyToId: m.replyToId,
    outcome: m.outcome,
    abstainReason: m.abstainReason,
    suggestHrContact: m.suggestHrContact,
    citations: citations
      .filter((c) => c.messageId === m.id)
      .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }))
      .map((c) => ({
        label: c.label,
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        documentVersion: c.documentVersion,
        sectionTitle: c.sectionTitle,
        pageNumber: c.pageNumber,
        snippet: c.snippet,
        fromEarlierVersion: c.fromEarlierVersion,
      })),
    feedback: feedback ? { rating: feedback.rating, reason: feedback.reason } : null,
    createdAt: m.createdAt.toISOString(),
  };
}

// ── Metering ─────────────────────────────────────────────────────────────────

interface PriceBook {
  anthropic: ModelPrice[];
  voyage: ModelPrice[];
}

function findPrice(book: PriceBook, provider: keyof PriceBook, model: string): ModelPrice | undefined {
  return book[provider].find((p) => p.modelId === model);
}

/** Used only for a fallback model missing from the price list: the dearest active Claude price (never under). */
function dearest(prices: ModelPrice[]): ModelPrice | undefined {
  return [...prices].sort((a, b) => Number(b.outputUsdPerMtok) - Number(a.outputUsdPerMtok))[0];
}

function embeddingUsageEvent(book: PriceBook, usage: QueryEmbeddingUsage): UsageEventInput {
  const price = findPrice(book, "voyage", usage.model);
  if (!price) throw new Error("no price for the embedding model"); // checked before the call
  const cost = toCost(costMicroUsd(price, { inputTokens: usage.totalTokens }), price.usdZarRate);
  return {
    eventType: "query_embedding",
    provider: "voyage",
    modelId: usage.model,
    priceId: price.id,
    inputTokens: Math.max(0, Math.round(usage.totalTokens)),
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: cost.usd,
    costZar: cost.zar,
    latencyMs: usage.latencyMs,
    outcome: "ok",
    idempotencyKey: `embed-query:${randomUUID()}`,
  };
}

export function createAssistantService({
  store,
  knowledge,
  provider,
  usage,
  incidents,
  logger,
  config,
  now = () => new Date(),
}: AssistantServiceDeps) {
  /** Single-instance lock (plan R7): one answer at a time per user's conversation. The database backs it up. */
  const inFlight = new Set<string>();
  const available = () => !!provider && knowledge.embeddingModel !== null;

  function chatUsageEvent(
    book: PriceBook,
    result: ChatResult,
    assistantId: string,
    outcome: string,
  ): UsageEventInput {
    let micro = 0n;
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const u of result.usage) {
      let price = findPrice(book, "anthropic", u.model);
      if (!price) {
        price = dearest(book.anthropic);
        logger.warn(
          { model: u.model },
          "no price row for a fallback model: priced at the dearest Claude rate",
        );
      }
      if (!price) throw new Error("no Claude price rows");
      micro += costMicroUsd(price, u);
      totals.input += u.inputTokens;
      totals.output += u.outputTokens;
      totals.cacheRead += u.cacheReadTokens;
      totals.cacheWrite += u.cacheWriteTokens;
    }
    const served = findPrice(book, "anthropic", result.servedModel) ?? dearest(book.anthropic)!;
    const cost = toCost(micro, served.usdZarRate);
    return {
      eventType: "chat_completion",
      provider: "anthropic",
      modelId: result.servedModel,
      priceId: served.id,
      inputTokens: totals.input,
      outputTokens: totals.output,
      cacheReadTokens: totals.cacheRead,
      cacheWriteTokens: totals.cacheWrite,
      costUsd: cost.usd,
      costZar: cost.zar,
      latencyMs: result.latencyMs,
      outcome,
      idempotencyKey: `chat:${assistantId}`,
    };
  }

  /** Marks the question failed (retryable with the same clientMessageId) and keeps any metering. */
  async function markFailed(
    ctx: TenantContext,
    userMessageId: string,
    events: UsageEventInput[],
    requestId: string,
  ) {
    try {
      await store.asTenant(ctx, async (s) => {
        await s.setUserMessageStatus(userMessageId, "failed");
        for (const e of events) await s.recordUsage(e);
      });
    } catch (err) {
      logger.error({ err }, "could not mark the question failed");
      return;
    }
    if (events.length > 0) await usage.afterUsage(ctx, requestId);
  }

  interface Interpreted {
    outcome: "answered" | "abstained";
    abstainReason: AbstainReason | null;
    content: string;
    suggestHrContact: boolean;
    labels: string[];
    invalidCitations: number;
  }

  function serverAbstention(reason: AbstainReason, invalidCitations = 0): Interpreted {
    return {
      outcome: "abstained",
      abstainReason: reason,
      content: abstentionText(reason),
      suggestHrContact: true,
      labels: [],
      invalidCitations,
    };
  }

  /** Turns the model's output into what is stored, applying every check in plan §4.1 steps 9–10. */
  function interpret(result: ChatResult, labels: string[]): Interpreted {
    if (result.stop === "refusal") return serverAbstention("refused");
    if (result.stop === "max_tokens") return serverAbstention("invalid_output");
    const parsed = parseModelAnswer(result.text);
    if (!parsed) return serverAbstention("invalid_output");
    const check = validateCitations(parsed, labels);
    if (!check.ok) return serverAbstention(check.reason, check.invalidCount);
    const answer = parsed.answer.trim();
    if (parsed.status === "answered") {
      if (!answer) return serverAbstention("invalid_output");
      return {
        outcome: "answered",
        abstainReason: null,
        content: answer,
        suggestHrContact: parsed.suggest_hr_contact,
        labels: check.labels,
        invalidCitations: 0,
      };
    }
    const reason = parsed.abstain_reason ?? "not_in_documents";
    return {
      outcome: "abstained",
      abstainReason: reason,
      content: answer || abstentionText(reason),
      suggestHrContact: true,
      labels: check.labels,
      invalidCitations: 0,
    };
  }

  async function loadPrices(ctx: TenantContext): Promise<PriceBook> {
    return store.asTenant(ctx, async (s) => ({
      anthropic: await s.listActivePrices("anthropic", now()),
      voyage: await s.listActivePrices("voyage", now()),
    }));
  }

  /** Refuses (503) when a configured model has no price row, so no call can go unmetered. */
  function assertPriced(book: PriceBook) {
    const missing = [
      ...[config.fastModel, config.qualityModel].filter((m) => !findPrice(book, "anthropic", m)),
      ...(knowledge.embeddingModel && !findPrice(book, "voyage", knowledge.embeddingModel)
        ? [knowledge.embeddingModel]
        : []),
    ];
    if (missing.length > 0) {
      logger.error({ models: missing }, "no active price row for a configured model: assistant refused");
      throw unavailable();
    }
  }

  async function runPipeline(
    ctx: TenantContext,
    conversationId: string,
    body: SendMessageRequest,
    requestId: string,
  ): Promise<SendMessageResponse> {
    const book = await loadPrices(ctx);
    assertPriced(book);

    // 1. Claim the question (or replay a finished one) in a short transaction.
    const claimed = await store.asTenant(ctx, async (s) => {
      const conversation = await s.getConversation(conversationId, { lock: true });
      if (!conversation) throw notFound();
      const existing = await s.getUserMessageByClientId(conversationId, body.clientMessageId);
      if (existing?.status === "complete") {
        const reply = await s.getReplyTo(existing.id);
        if (!reply) throw new Error("answered question without a reply");
        const citations = await s.listCitations([reply.id]);
        return { kind: "replay" as const, conversation, question: existing, reply, citations };
      }
      if (conversation.status === "archived") {
        throw new AppError("CONFLICT", "This conversation is archived. Restore it to continue.");
      }
      // This process holds the conversation's lock, so any other pending question was left behind by a
      // request that crashed or timed out: release it so the conversation isn't stuck.
      for (const p of await s.listPendingUserMessages(conversationId)) {
        if (p.id !== existing?.id) await s.setUserMessageStatus(p.id, "failed");
      }
      const question = existing
        ? existing.status === "pending"
          ? existing
          : (await s.setUserMessageStatus(existing.id, "pending"))!
        : await s.insertUserMessage({
            id: randomUUID(),
            conversationId,
            content: body.content,
            clientMessageId: body.clientMessageId,
          });
      await s.touchConversation(conversationId);
      const recent = await s.listMessages(conversationId, { last: HISTORY_LOAD });
      return { kind: "new" as const, conversation, question, recent };
    });

    if (claimed.kind === "replay") {
      return {
        conversation: toConversationSummary(claimed.conversation),
        userMessage: toChatMessage(claimed.question),
        assistantMessage: toChatMessage(claimed.reply, claimed.citations),
      };
    }

    const { question, recent } = claimed;
    const questionText = question.content;

    // 1b. M7: nothing billable once the month's allowance is used up. The question stays retryable (failed).
    try {
      await usage.assertAiAvailable(ctx, "assistant");
    } catch (err) {
      await markFailed(ctx, question.id, [], requestId);
      throw err;
    }

    // History: earlier complete question/answer pairs (never this question).
    const replies = new Map(recent.filter((m) => m.role === "assistant").map((m) => [m.replyToId, m]));
    const pairs = recent
      .filter(
        (m) => m.role === "user" && m.id !== question.id && m.status === "complete" && replies.has(m.id),
      )
      .map((m) => ({ question: m.content, answer: replies.get(m.id)!.content }));
    const previousQuestion = pairs.at(-1)?.question;

    // 2. Retrieval (tenant-filtered in SQL). Short follow-ups include the previous question.
    const retrievalText = retrievalTextFor(questionText, previousQuestion);
    let hits: ChunkHit[];
    let embedEvent: UsageEventInput;
    try {
      const r = await knowledge.retrieveWithUsage(ctx, retrievalText, { limit: config.maxPassages });
      hits = r.hits;
      embedEvent = embeddingUsageEvent(book, r.embedding);
    } catch (err) {
      await markFailed(ctx, question.id, [], requestId);
      throw err;
    }

    const assistantId = randomUUID();
    let interpreted: Interpreted;
    let decision: RouteDecision | null = null;
    let result: ChatResult | null = null;
    const passages = hits.slice(0, config.maxPassages).map((h, i) => ({ ...h, label: `S${i + 1}` }));

    if (passages.length === 0) {
      // 3. Nothing relevant enough: abstain without calling Claude (nothing billed for it).
      interpreted = serverAbstention("no_evidence");
    } else {
      // 4. Prompt, route, call.
      decision = chooseRoute({ question: questionText, passages }, config.routing);
      const quality = decision.route === "quality";
      try {
        result = await provider!.generateAnswer({
          model: quality ? config.qualityModel : config.fastModel,
          system: SYSTEM_PROMPT,
          messages: [
            ...capHistory(pairs),
            {
              role: "user",
              content: buildUserTurn({
                today: saToday(now()),
                passages: passages.map((p) => ({
                  label: p.label,
                  title: p.documentTitle,
                  sectionTitle: p.sectionTitle,
                  pageNumber: p.pageNumber,
                  text: p.text,
                })),
                question: questionText,
              }),
            },
          ],
          outputSchema: ANSWER_OUTPUT_SCHEMA,
          maxTokens: quality ? config.maxTokensQuality : config.maxTokensFast,
          effort: quality ? config.effortQuality : config.effortFast,
        });
      } catch (err) {
        await markFailed(ctx, question.id, [embedEvent], requestId);
        if (err instanceof ChatProviderError) {
          logger.warn({ code: err.code, status: err.status, route: decision.route }, "assistant call failed");
          if (err.code !== "not_configured" && err.code !== "bad_request") {
            void incidents?.record("ai.chat_provider_failed", {
              detailCode: err.status ? `http_${err.status}` : err.code,
              correlationId: requestId,
            });
          }
          throw err.code === "not_configured" ? unavailable() : providerBusy();
        }
        throw err;
      }
      interpreted = interpret(
        result,
        passages.map((p) => p.label),
      );
    }

    // 5. Persist everything in one transaction.
    const byLabel = new Map(passages.map((p) => [p.label, p]));
    const citations: NewCitation[] = interpreted.labels.map((label) => {
      const p = byLabel.get(label)!;
      return {
        label,
        documentId: p.documentId,
        documentVersion: p.version,
        chunkId: p.chunkId,
        sectionTitle: p.sectionTitle ? p.sectionTitle.slice(0, 300) : null,
        pageNumber: p.pageNumber,
        snippet: snippetOf(p.text),
      };
    });
    const tokens = result
      ? {
          input: result.usage.reduce((n, u) => n + u.inputTokens, 0),
          output: result.usage.reduce((n, u) => n + u.outputTokens, 0),
        }
      : null;
    const newMessage: NewAssistantMessage = {
      id: assistantId,
      conversationId,
      replyToId: question.id,
      content: interpreted.content.slice(0, 8000),
      outcome: interpreted.outcome,
      abstainReason: interpreted.abstainReason,
      suggestHrContact: interpreted.suggestHrContact,
      modelId: result ? result.servedModel : null,
      route: decision ? decision.route : "none",
      routeReason: decision && decision.reasons.length > 0 ? decision.reasons.join(",") : null,
      promptVersion: result ? PROMPT_VERSION : null,
      inputTokens: tokens?.input ?? null,
      outputTokens: tokens?.output ?? null,
      latencyMs: result?.latencyMs ?? null,
    };
    const outcomeCode = interpreted.abstainReason ?? interpreted.outcome;

    const saved = await store.asTenant(ctx, async (s) => {
      const assistant = await s.insertAssistantMessage(newMessage);
      if (citations.length > 0) await s.insertCitations(assistant.id, citations);
      const userMessage = await s.setUserMessageStatus(question.id, "complete");
      const conversation = await s.touchConversation(conversationId);
      await s.recordUsage(embedEvent);
      if (result) await s.recordUsage(chatUsageEvent(book, result, assistant.id, outcomeCode));
      return { assistant, userMessage: userMessage!, conversation: conversation! };
    });
    await usage.afterUsage(ctx, requestId);

    logger.info(
      {
        companyId: ctx.companyId,
        route: newMessage.route,
        routeReason: newMessage.routeReason,
        model: newMessage.modelId,
        inputTokens: newMessage.inputTokens,
        outputTokens: newMessage.outputTokens,
        latencyMs: newMessage.latencyMs,
        outcome: outcomeCode,
        passages: passages.length,
        citations: citations.length,
        invalidCitations: interpreted.invalidCitations,
      },
      "assistant answer",
    );

    const views: CitationView[] = citations.map((c) => ({
      ...c,
      messageId: saved.assistant.id,
      documentTitle: byLabel.get(c.label)!.documentTitle,
      fromEarlierVersion: false,
    }));
    return {
      conversation: toConversationSummary(saved.conversation),
      userMessage: toChatMessage(saved.userMessage),
      assistantMessage: toChatMessage(saved.assistant, views),
    };
  }

  return {
    /** Whether the assistant can answer right now (both the chat model and embeddings are configured). */
    status() {
      return { available: available() };
    },

    async list(ctx: TenantContext, query: ListConversationsQuery): Promise<ListConversationsResponse> {
      const before = query.cursor ? decodeCursor(query.cursor) : null;
      const rows = await store.asTenant(ctx, (s) =>
        s.listConversations({
          status: query.status ?? "active",
          before,
          limit: CONVERSATIONS_PAGE_SIZE + 1,
        }),
      );
      const page = rows.slice(0, CONVERSATIONS_PAGE_SIZE);
      return {
        conversations: page.map(toConversationSummary),
        nextCursor: rows.length > CONVERSATIONS_PAGE_SIZE ? encodeCursor(page.at(-1)!) : null,
      };
    },

    async create(ctx: TenantContext, body: CreateConversationRequest): Promise<ConversationSummary> {
      const c = await store.asTenant(ctx, (s) =>
        s.insertConversation({ id: randomUUID(), title: conversationTitle(body.question) }),
      );
      return toConversationSummary(c);
    },

    async get(ctx: TenantContext, id: string): Promise<ConversationDetail> {
      return store.asTenant(ctx, async (s) => {
        const conversation = await s.getConversation(id);
        if (!conversation) throw notFound();
        const messages = await s.listMessages(id, { last: DETAIL_MESSAGE_CAP });
        const assistantIds = messages.filter((m) => m.role === "assistant").map((m) => m.id);
        const citations = await s.listCitations(assistantIds);
        const feedback = new Map((await s.listFeedback(assistantIds)).map((f) => [f.messageId, f]));
        return {
          conversation: toConversationSummary(conversation),
          messages: messages.map((m) => toChatMessage(m, citations, feedback.get(m.id) ?? null)),
        };
      });
    },

    async update(
      ctx: TenantContext,
      id: string,
      body: UpdateConversationRequest,
    ): Promise<ConversationSummary> {
      const c = await store.asTenant(ctx, async (s) => {
        if (!(await s.getConversation(id, { lock: true }))) throw notFound();
        return s.setConversationStatus(id, body.status);
      });
      if (!c) throw notFound();
      return toConversationSummary(c);
    },

    async sendMessage(
      ctx: TenantContext,
      conversationId: string,
      body: SendMessageRequest,
      requestId: string = randomUUID(),
    ): Promise<SendMessageResponse> {
      if (!available()) throw unavailable();
      const key = `${ctx.companyId}:${ctx.userId}:${conversationId}`;
      if (inFlight.has(key)) throw busy();
      inFlight.add(key);
      try {
        return await runPipeline(ctx, conversationId, body, requestId);
      } finally {
        inFlight.delete(key);
      }
    },

    async feedback(
      ctx: TenantContext,
      messageId: string,
      body: MessageFeedbackRequest,
    ): Promise<MessageFeedbackResponse> {
      const saved = await store.asTenant(ctx, async (s) => {
        const m = await s.getMessage(messageId);
        if (!m || m.role !== "assistant") throw notFound();
        return s.upsertFeedback({
          messageId,
          rating: body.rating,
          reason: body.rating === "not_helpful" ? (body.reason ?? null) : null,
        });
      });
      return { messageId, feedback: { rating: saved.rating, reason: saved.reason } };
    },
  };
}

export type AssistantService = ReturnType<typeof createAssistantService>;
