import { describe, expect, it, vi } from "vitest";
import { EMBEDDING_DIMENSION, EmbeddingError, toPgVector } from "./embeddings";
import { createVoyageEmbeddingProvider, VOYAGE_BATCH_SIZE } from "./voyage";

const vec = (seed: number) => Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => ((i + seed) % 7) / 7);

function okResponse(n: number, tokens = 10) {
  return new Response(
    JSON.stringify({
      object: "list",
      // Deliberately out of order: the adapter must place vectors by `index`.
      data: Array.from({ length: n }, (_, i) => ({
        object: "embedding",
        embedding: vec(i),
        index: i,
      })).reverse(),
      model: "voyage-4-lite",
      usage: { total_tokens: tokens },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function setup(responses: (Response | Error)[]) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => {
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async (_ms: number) => {});
  const provider = createVoyageEmbeddingProvider({
    apiKey: "test-key-123456",
    model: "voyage-4-lite",
    timeoutMs: 1000,
    fetch: fetch as unknown as typeof globalThis.fetch,
    sleep,
    random: () => 0,
  });
  return { provider, fetch, sleep };
}

const bodyOf = (fetch: ReturnType<typeof setup>["fetch"], call = 0) =>
  JSON.parse(String(fetch.mock.calls[call]![1]!.body));

describe("Voyage embedding provider", () => {
  it("sends document passages with the fixed dimension and returns vectors in input order", async () => {
    const { provider, fetch } = setup([okResponse(3, 42)]);
    const r = await provider.embedDocuments(["a", "b", "c"]);

    expect(r.vectors).toEqual([vec(0), vec(1), vec(2)]);
    expect(r.totalTokens).toBe(42);
    expect(r.model).toBe("voyage-4-lite");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.voyageai.com/v1/embeddings");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer test-key-123456");
    expect(bodyOf(fetch)).toEqual({
      input: ["a", "b", "c"],
      model: "voyage-4-lite",
      input_type: "document",
      output_dimension: 1024,
      truncation: true,
    });
  });

  it("marks queries as queries", async () => {
    const { provider, fetch } = setup([okResponse(1)]);
    const r = await provider.embedQuery("How much leave?");
    expect(r.vector).toEqual(vec(0));
    expect(bodyOf(fetch).input_type).toBe("query");
  });

  it(`batches at most ${VOYAGE_BATCH_SIZE} texts per request`, async () => {
    const total = VOYAGE_BATCH_SIZE * 2 + 5;
    const { provider, fetch } = setup([
      okResponse(VOYAGE_BATCH_SIZE, 1),
      okResponse(VOYAGE_BATCH_SIZE, 2),
      okResponse(5, 3),
    ]);
    const r = await provider.embedDocuments(Array.from({ length: total }, (_, i) => `t${i}`));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetch, 2).input).toHaveLength(5);
    expect(r.vectors).toHaveLength(total);
    expect(r.totalTokens).toBe(6);
  });

  it("retries 429, 5xx and network errors with backoff, then succeeds", async () => {
    const { provider, fetch, sleep } = setup([
      new Response("slow down", { status: 429 }),
      new Response("oops", { status: 503 }),
      new TypeError("fetch failed"),
      okResponse(1),
    ]);
    await expect(provider.embedQuery("q")).resolves.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000, 4000]);
  });

  it("gives up after the retries with a retryable error", async () => {
    const { provider } = setup(Array.from({ length: 4 }, () => new Response("", { status: 429 })));
    const err = await provider.embedQuery("q").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingError);
    expect(err).toMatchObject({ code: "rate_limited", retryable: true, status: 429 });
  });

  it("does not retry a rejected key in-process, but lets the job retry later", async () => {
    const { provider, fetch } = setup([new Response("", { status: 401 })]);
    await expect(provider.embedQuery("q")).rejects.toMatchObject({ code: "auth", retryable: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("treats other 4xx as permanent", async () => {
    const { provider } = setup([new Response("", { status: 400 })]);
    await expect(provider.embedQuery("q")).rejects.toMatchObject({ code: "bad_request", retryable: false });
  });

  it.each([
    ["a vector of the wrong size", ["a"], { data: [{ embedding: [1, 2, 3], index: 0 }] }],
    ["fewer vectors than texts", ["a", "b"], { data: [{ embedding: vec(0), index: 0 }] }],
    [
      "duplicate indexes",
      ["a", "b"],
      {
        data: [
          { embedding: vec(0), index: 0 },
          { embedding: vec(1), index: 0 },
        ],
      },
    ],
  ])("rejects %s", async (_label, texts, body) => {
    const { provider } = setup([new Response(JSON.stringify(body), { status: 200 })]);
    await expect(provider.embedDocuments(texts)).rejects.toMatchObject({ code: "bad_response" });
  });

  it("never puts the response body or input text in its errors", async () => {
    const { provider } = setup([new Response("echo: SECRET-POLICY-TEXT", { status: 400 })]);
    const err = (await provider.embedDocuments(["SECRET-POLICY-TEXT"]).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain("SECRET");
    expect(JSON.stringify(err)).not.toContain("SECRET");
  });

  it("embeds several queries in one request", async () => {
    const { provider, fetch } = setup([okResponse(3)]);
    const r = await provider.embedQueries(["a", "b", "c"]);
    expect(r.vectors).toHaveLength(3);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetch).input_type).toBe("query");
  });
});

describe("toPgVector", () => {
  it("formats a valid vector and refuses anything else", () => {
    expect(toPgVector(vec(0)).startsWith("[0,")).toBe(true);
    expect(() => toPgVector([1, 2])).toThrow(EmbeddingError);
    expect(() => toPgVector([...vec(0).slice(1), Number.NaN])).toThrow(EmbeddingError);
  });
});
