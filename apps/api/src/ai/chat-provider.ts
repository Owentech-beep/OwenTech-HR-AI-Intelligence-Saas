/**
 * Chat model adapter (Technical Spec §8.4, M5 plan §4.1 step 8). Business logic depends on this interface only,
 * so the provider (Claude today) can be replaced or faked in tests. Implementations must never log prompts,
 * questions, documents or answers.
 */

export type Effort = "low" | "medium" | "high";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  system: string;
  /** Alternating turns, starting and ending with a user turn. */
  messages: ChatTurn[];
  /** JSON schema the answer must follow (structured output). */
  outputSchema: Record<string, unknown>;
  maxTokens: number;
  effort: Effort;
}

/** Tokens billed by the provider for one model that ran during the call. */
export interface ModelUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ChatResult {
  /**
   * `complete`: the model finished; `text` holds its JSON. `refusal`: the provider declined on safety grounds.
   * `max_tokens`: cut off before the JSON was finished.
   */
  stop: "complete" | "refusal" | "max_tokens";
  text: string;
  /** The model that produced the final output (differs from the request when a refusal fallback served it). */
  servedModel: string;
  /** One entry per model that ran (more than one only when a refusal fallback ran). Always at least one. */
  usage: ModelUsage[];
  latencyMs: number;
}

export interface ChatModelProvider {
  generateAnswer(request: ChatRequest): Promise<ChatResult>;
}

/**
 * The call failed and nothing usable came back. The message is fixed text plus an HTTP status at most: never
 * provider response bodies, which could echo the prompt.
 */
export class ChatProviderError extends Error {
  constructor(
    readonly code: "unavailable" | "rate_limited" | "timeout" | "auth" | "bad_request" | "not_configured",
    readonly status?: number,
  ) {
    super(`chat provider error: ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "ChatProviderError";
  }
}

/** Used where no key is configured (Owen adds ANTHROPIC_API_KEY near launch): every call fails clearly. */
export const unconfiguredChatProvider: ChatModelProvider = {
  generateAnswer: () => Promise.reject(new ChatProviderError("not_configured")),
};
