import {
  ErrorCode,
  assistantStatusResponseSchema,
  conversationDetailSchema,
  conversationResponseSchema,
  listConversationsResponseSchema,
  messageFeedbackResponseSchema,
  sendMessageResponseSchema,
  type ConversationDetail,
  type ConversationStatus,
  type ConversationSummary,
  type FeedbackRating,
  type FeedbackReason,
  type ListConversationsResponse,
  type MessageFeedbackResponse,
  type SendMessageResponse,
} from "@owentech/shared";
import { ApiError, apiGet, apiPatch, apiPost, type ApiRequestOptions } from "./api";

/** API calls for the HR assistant (M5). Contracts come from @owentech/shared. */

export function fetchAssistantStatus(options: ApiRequestOptions): Promise<{ available: boolean }> {
  return apiGet("/assistant/status", assistantStatusResponseSchema, options);
}

export function listConversations(
  options: ApiRequestOptions & { status?: ConversationStatus; cursor?: string | null },
): Promise<ListConversationsResponse> {
  const params = new URLSearchParams();
  if (options.status && options.status !== "active") params.set("status", options.status);
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return apiGet(`/conversations${qs ? `?${qs}` : ""}`, listConversationsResponseSchema, options);
}

export async function createConversation(
  question: string,
  options: ApiRequestOptions,
): Promise<ConversationSummary> {
  return (await apiPost("/conversations", { question }, conversationResponseSchema, options)).conversation;
}

export function fetchConversation(id: string, options: ApiRequestOptions): Promise<ConversationDetail> {
  return apiGet(`/conversations/${encodeURIComponent(id)}`, conversationDetailSchema, options);
}

export async function setConversationStatus(
  id: string,
  status: ConversationStatus,
  options: ApiRequestOptions,
): Promise<ConversationSummary> {
  return (
    await apiPatch(
      `/conversations/${encodeURIComponent(id)}`,
      { status },
      conversationResponseSchema,
      options,
    )
  ).conversation;
}

export function sendMessage(
  conversationId: string,
  body: { content: string; clientMessageId: string },
  options: ApiRequestOptions,
): Promise<SendMessageResponse> {
  return apiPost(
    `/conversations/${encodeURIComponent(conversationId)}/messages`,
    body,
    sendMessageResponseSchema,
    options,
  );
}

export function sendFeedback(
  messageId: string,
  body: { rating: FeedbackRating; reason?: FeedbackReason | null },
  options: ApiRequestOptions,
): Promise<MessageFeedbackResponse> {
  return apiPost(
    `/messages/${encodeURIComponent(messageId)}/feedback`,
    body,
    messageFeedbackResponseSchema,
    options,
  );
}

/** What to tell the employee when sending a question fails. `retry` = the same question can be sent again. */
export function sendErrorCopy(err: unknown): { message: string; retry: boolean } {
  if (err instanceof ApiError) {
    switch (err.code) {
      case ErrorCode.SERVICE_UNAVAILABLE:
        return { message: err.message || "The assistant is busy. Try again in a minute.", retry: true };
      case ErrorCode.CONVERSATION_BUSY:
        return { message: "An answer is still being prepared. Please wait a moment.", retry: true };
      case ErrorCode.RATE_LIMITED:
        return {
          message: "You’ve asked a lot of questions in a short time. Please wait a few minutes.",
          retry: true,
        };
      case ErrorCode.AI_ALLOWANCE_EXHAUSTED:
        return {
          message: "This month’s AI allowance is used up. Your HR team can still help: raise an HR request.",
          retry: false,
        };
      case ErrorCode.FEATURE_NOT_IN_PLAN:
        return { message: "Your company’s plan doesn’t include the HR assistant.", retry: false };
      case ErrorCode.QUOTA_EXCEEDED:
        return {
          message: "Your company has reached its plan limit. Your company admin can help.",
          retry: false,
        };
      case ErrorCode.VALIDATION_FAILED:
        return { message: "Type a question between 2 and 2,000 characters.", retry: false };
      case ErrorCode.CONFLICT:
        return { message: err.message, retry: false };
      case ErrorCode.UNAUTHENTICATED:
        return { message: "Your session has ended. Sign in again and retry.", retry: false };
      case ErrorCode.COMPANY_SUSPENDED:
        return { message: "This company’s workspace is paused. Contact your company admin.", retry: false };
      default:
        return {
          message: err.requestId
            ? `Something went wrong. Try again; if it keeps happening, quote reference ${err.requestId}.`
            : "Something went wrong. Try again.",
          retry: true,
        };
    }
  }
  return { message: "We couldn’t reach the assistant. Check your connection and try again.", retry: true };
}

// ── Answer text → blocks ─────────────────────────────────────────────────────

/** A run of plain text or a citation marker ([S1] → label "S1"). */
export type Segment = { kind: "text"; text: string } | { kind: "cite"; label: string };
export type AnswerBlock = { kind: "paragraph"; segments: Segment[] } | { kind: "list"; items: Segment[][] };

const MARKER = /\[(S\d+(?:\s*,\s*S\d+)*)\]/g;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

/** Splits a line into text and citation markers. Everything else stays literal text (never HTML). */
export function segmentsOf(line: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of line.matchAll(MARKER)) {
    if (m.index > last) out.push({ kind: "text", text: line.slice(last, m.index) });
    for (const label of m[1]!.split(",")) out.push({ kind: "cite", label: label.trim() });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ kind: "text", text: line.slice(last) });
  return out;
}

/**
 * Parses the assistant's plain text into paragraphs and "- " bullet lists. The result is rendered as React
 * text nodes only: there is no HTML or markdown rendering anywhere (threat model T17).
 */
export function parseAnswer(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "paragraph", segments: segmentsOf(para.join(" ")) });
    para = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ kind: "list", items: list.map(segmentsOf) });
    list = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
    } else if (BULLET.test(line)) {
      flushPara();
      list.push(line.replace(BULLET, ""));
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return blocks;
}

/** "S3" → "3" (the chip shows the number only). */
export function citationNumber(label: string): string {
  return label.replace(/^S/, "");
}

/** A UUID for each question, so a retry after a network error can't create a second answer. */
export function newClientMessageId(): string {
  return crypto.randomUUID();
}
