import Anthropic from "@anthropic-ai/sdk";
import {
  ChatProviderError,
  type ChatModelProvider,
  type ChatRequest,
  type ChatResult,
  type ModelUsage,
} from "./chat-provider";

/**
 * Claude adapter (ADR-005, M5 plan §4.1 step 8) on the official SDK.
 *
 * - Structured output (`output_config.format`, JSON schema) and adaptive thinking with `effort` from config.
 *   No temperature: current models reject sampling parameters. No tools: the model can only produce text.
 * - Timeout and retries come from config (SDK retries cover 408/409/429/5xx and connection errors).
 * - Optional server-side refusal fallback (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`):
 *   when the model declines on safety grounds, Anthropic reruns the request on its default fallback model.
 *   On models without fallbacks (Haiku) the request simply runs alone. The result still goes through
 *   citation validation like any other answer.
 * - Usage is read per model from `usage.iterations` when present, so a fallback model's tokens are priced at
 *   that model's rate.
 */
export const REFUSAL_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface AnthropicOptions {
  apiKey: string;
  timeoutMs: number;
  maxRetries: number;
  refusalFallback: boolean;
  /** Test seam: a client with the same `beta.messages.create` shape. */
  client?: Pick<Anthropic, "beta">;
  now?: () => number;
}

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

function readUsage(message: BetaMessage, requested: string): ModelUsage[] {
  const u = message.usage;
  const iterations = u.iterations ?? [];
  const perModel = iterations
    .filter((it) => it.type === "message" || it.type === "fallback_message")
    .map((it) => ({
      model: ("model" in it && it.model) || requested,
      inputTokens: it.input_tokens ?? 0,
      outputTokens: it.output_tokens ?? 0,
      cacheReadTokens: it.cache_read_input_tokens ?? 0,
      cacheWriteTokens: it.cache_creation_input_tokens ?? 0,
    }));
  if (perModel.length > 0) return perModel;
  return [
    {
      model: message.model || requested,
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    },
  ];
}

/** Maps SDK errors to provider errors without keeping their messages (which may quote the request). */
export function mapAnthropicError(err: unknown): ChatProviderError {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new ChatProviderError("timeout");
  if (err instanceof Anthropic.APIConnectionError) return new ChatProviderError("unavailable");
  if (err instanceof Anthropic.RateLimitError) return new ChatProviderError("rate_limited", 429);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ChatProviderError("auth", err.status);
  }
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === "number" ? err.status : undefined;
    if (status === undefined || status === 408 || status === 409 || status >= 500) {
      return new ChatProviderError("unavailable", status);
    }
    return new ChatProviderError("bad_request", status);
  }
  return new ChatProviderError("unavailable");
}

export function createAnthropicChatProvider(opts: AnthropicOptions): ChatModelProvider {
  const client =
    opts.client ??
    new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs, maxRetries: opts.maxRetries });
  const now = opts.now ?? Date.now;

  return {
    async generateAnswer(req: ChatRequest): Promise<ChatResult> {
      const started = now();
      let message: BetaMessage;
      try {
        message = await client.beta.messages.create({
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages,
          thinking: { type: "adaptive" },
          output_config: { effort: req.effort, format: { type: "json_schema", schema: req.outputSchema } },
          ...(opts.refusalFallback ? { betas: [REFUSAL_FALLBACK_BETA], fallbacks: "default" as const } : {}),
        });
      } catch (err) {
        throw mapAnthropicError(err);
      }

      const text = message.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      const stop =
        message.stop_reason === "refusal"
          ? "refusal"
          : message.stop_reason === "max_tokens"
            ? "max_tokens"
            : "complete";
      return {
        stop,
        text,
        servedModel: message.model || req.model,
        usage: readUsage(message, req.model),
        latencyMs: Math.max(0, now() - started),
      };
    },
  };
}
