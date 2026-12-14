import type {
  AbstainReason,
  ConversationStatus,
  FeedbackRating,
  FeedbackReason,
  MessageOutcome,
} from "@owentech/shared";
import type { ModelPrice } from "../ai/pricing";
import type { TenantContext } from "../tenancy/types";

/** Rows as the API role sees them (RLS: only the current user's own conversations in the current company). */
export interface ConversationRecord {
  id: string;
  userId: string;
  title: string;
  status: ConversationStatus;
  lastMessageAt: Date;
  createdAt: Date;
}

export type MessageStatus = "pending" | "complete" | "failed";

export interface MessageRecord {
  id: string;
  conversationId: string;
  userId: string | null;
  role: "user" | "assistant";
  content: string;
  clientMessageId: string | null;
  replyToId: string | null;
  status: MessageStatus;
  outcome: MessageOutcome | null;
  abstainReason: AbstainReason | null;
  suggestHrContact: boolean;
  modelId: string | null;
  route: "fast" | "quality" | "none" | null;
  routeReason: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  createdAt: Date;
}

export interface NewAssistantMessage {
  id: string;
  conversationId: string;
  replyToId: string;
  content: string;
  outcome: MessageOutcome;
  abstainReason: AbstainReason | null;
  suggestHrContact: boolean;
  modelId: string | null;
  route: "fast" | "quality" | "none";
  routeReason: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
}

export interface NewCitation {
  label: string;
  documentId: string;
  documentVersion: number;
  chunkId: string;
  sectionTitle: string | null;
  pageNumber: number | null;
  snippet: string;
}

/** A stored citation with the cited document's current title and status (same company). */
export interface CitationView extends NewCitation {
  messageId: string;
  documentTitle: string;
  /** The cited version is no longer the active one (replaced or archived). */
  fromEarlierVersion: boolean;
}

export interface FeedbackRecord {
  messageId: string;
  rating: FeedbackRating;
  reason: FeedbackReason | null;
}

export interface UsageEventInput {
  eventType: "chat_completion" | "query_embedding" | "document_embedding";
  provider: "anthropic" | "voyage";
  modelId: string;
  priceId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: string;
  costZar: string;
  latencyMs: number | null;
  outcome: string | null;
  /**
   * `chat:<assistant message id>`, `embed-query:<attempt id>` or `doc-embed:<job id>`; unique per company.
   */
  idempotencyKey: string;
}

/** Tenant-scoped assistant queries (runs as app_api with the caller's company and user). */
export interface AssistantScope {
  readonly ctx: TenantContext;
  getConversation(id: string, opts?: { lock?: boolean }): Promise<ConversationRecord | null>;
  /** Own conversations, newest activity first; `before` continues after the given position. */
  listConversations(opts: {
    status: ConversationStatus;
    before: { at: Date; id: string } | null;
    limit: number;
  }): Promise<ConversationRecord[]>;
  insertConversation(c: { id: string; title: string }): Promise<ConversationRecord>;
  setConversationStatus(id: string, status: ConversationStatus): Promise<ConversationRecord | null>;
  /** Sets last_message_at to the database's current time. */
  touchConversation(id: string): Promise<ConversationRecord | null>;
  getUserMessageByClientId(conversationId: string, clientMessageId: string): Promise<MessageRecord | null>;
  listPendingUserMessages(conversationId: string): Promise<MessageRecord[]>;
  insertUserMessage(m: {
    id: string;
    conversationId: string;
    content: string;
    clientMessageId: string;
  }): Promise<MessageRecord>;
  setUserMessageStatus(id: string, status: MessageStatus): Promise<MessageRecord | null>;
  getReplyTo(userMessageId: string): Promise<MessageRecord | null>;
  getMessage(id: string): Promise<MessageRecord | null>;
  /** Oldest first. With `last`, only the most recent N messages (still oldest first). */
  listMessages(conversationId: string, opts?: { last?: number }): Promise<MessageRecord[]>;
  insertAssistantMessage(m: NewAssistantMessage): Promise<MessageRecord>;
  insertCitations(messageId: string, citations: NewCitation[]): Promise<void>;
  listCitations(messageIds: string[]): Promise<CitationView[]>;
  listFeedback(messageIds: string[]): Promise<FeedbackRecord[]>;
  upsertFeedback(f: FeedbackRecord): Promise<FeedbackRecord>;
  recordUsage(event: UsageEventInput): Promise<void>;
  /** Price rows in effect at `at` for this provider (the newest version of each model). */
  listActivePrices(provider: "anthropic" | "voyage", at: Date): Promise<ModelPrice[]>;
}

export interface AssistantStore {
  asTenant<T>(ctx: TenantContext, fn: (scope: AssistantScope) => Promise<T>): Promise<T>;
}
