import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { REFUSAL_FALLBACK_BETA, createAnthropicChatProvider } from "./anthropic";
import { ChatProviderError, type ChatRequest } from "./chat-provider";

/** The Claude adapter against a mocked SDK client: request shape, output, usage and error mapping. */
const REQUEST: ChatRequest = {
  model: "claude-haiku-5-5",
  system: "system rules",
  messages: [{ role: "user", content: "question" }],
  outputSchema: { type: "object" },
  maxTokens: 2000,
  effort: "low",
};

function message(over: Record<string, unknown> = {}) {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: '{"status":"answered"' },
      { type: "text", text: "}" },
    ],
    stop_reason: "end_turn",
    usage: {
      input_tokens: 900,
      output_tokens: 120,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
      iterations: null,
    },
    ...over,
  };
}

function fakeClient(respond: () => unknown) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          return respond();
        },
      },
    },
  };
  return { client: client as unknown as Pick<Anthropic, "beta">, calls };
}

function provider(respond: () => unknown, refusalFallback = true) {
  const f = fakeClient(respond);
  let t = 1000;
  const p = createAnthropicChatProvider({
    apiKey: "unused-in-tests",
    timeoutMs: 30_000,
    maxRetries: 1,
    refusalFallback,
    client: f.client,
    now: () => (t += 250),
  });
  return { p, calls: f.calls };
}

describe("createAnthropicChatProvider", () => {
  it("sends structured output, adaptive thinking and effort; no sampling parameters or tools", async () => {
    const { p, calls } = provider(() => message());
    const r = await p.generateAnswer(REQUEST);
    expect(calls[0]).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 2000,
      system: "system rules",
      messages: [{ role: "user", content: "question" }],
      thinking: { type: "adaptive" },
      output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object" } } },
      betas: [REFUSAL_FALLBACK_BETA],
      fallbacks: "default",
    });
    expect(calls[0]).not.toHaveProperty("temperature");
    expect(calls[0]).not.toHaveProperty("tools");
    expect(r).toEqual({
      stop: "complete",
      text: '{"status":"answered"}',
      servedModel: "claude-haiku-5-5",
      usage: [
        {
          model: "claude-haiku-5-5",
          inputTokens: 900,
          outputTokens: 120,
          cacheReadTokens: 10,
          cacheWriteTokens: 5,
        },
      ],
      latencyMs: 250,
    });
  });

  it("omits the fallback beta when it is turned off", async () => {
    const { p, calls } = provider(() => message(), false);
    await p.generateAnswer(REQUEST);
    expect(calls[0]).not.toHaveProperty("betas");
    expect(calls[0]).not.toHaveProperty("fallbacks");
  });

  it("reads per-model usage when a refusal fallback served the answer", async () => {
    const { p } = provider(() =>
      message({
        model: "claude-sonnet-5",
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          iterations: [
            {
              type: "message",
              model: "claude-sonnet-5-5",
              input_tokens: 800,
              output_tokens: 5,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            {
              type: "fallback_message",
              model: "claude-sonnet-5",
              input_tokens: 800,
              output_tokens: 90,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          ],
        },
      }),
    );
    const r = await p.generateAnswer({ ...REQUEST, model: "claude-sonnet-5-5" });
    expect(r.servedModel).toBe("claude-sonnet-5");
    expect(r.usage.map((u) => [u.model, u.inputTokens, u.outputTokens])).toEqual([
      ["claude-sonnet-5-5", 800, 5],
      ["claude-sonnet-5", 800, 90],
    ]);
  });

  it("reports a refusal and a max_tokens cut-off, with usage still read", async () => {
    const refused = await provider(() => message({ stop_reason: "refusal", content: [] })).p.generateAnswer(
      REQUEST,
    );
    expect(refused).toMatchObject({ stop: "refusal", text: "" });
    expect(refused.usage[0]!.inputTokens).toBe(900);
    const cut = await provider(() => message({ stop_reason: "max_tokens" })).p.generateAnswer(REQUEST);
    expect(cut.stop).toBe("max_tokens");
  });

  const headers = new Headers();
  it.each([
    [
      "429",
      () => Anthropic.APIError.generate(429, { error: {} }, "ECHO of the prompt", headers),
      "rate_limited",
    ],
    [
      "529 overloaded",
      () => Anthropic.APIError.generate(529, { error: {} }, "ECHO of the prompt", headers),
      "unavailable",
    ],
    [
      "500",
      () => Anthropic.APIError.generate(500, { error: {} }, "ECHO of the prompt", headers),
      "unavailable",
    ],
    ["timeout", () => new Anthropic.APIConnectionTimeoutError(), "timeout"],
    ["network", () => new Anthropic.APIConnectionError({ message: "ECHO of the prompt" }), "unavailable"],
    ["401", () => Anthropic.APIError.generate(401, { error: {} }, "ECHO of the prompt", headers), "auth"],
    [
      "400",
      () => Anthropic.APIError.generate(400, { error: {} }, "ECHO of the prompt", headers),
      "bad_request",
    ],
    ["unknown", () => new Error("ECHO of the prompt"), "unavailable"],
  ])("maps a %s error without keeping its message", async (_name, make, code) => {
    const { p } = provider(() => {
      throw make();
    });
    const err = await p.generateAnswer(REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect((err as ChatProviderError).code).toBe(code);
    expect((err as Error).message).not.toContain("ECHO");
  });
});
