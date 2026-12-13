import {
  EMBEDDING_DIMENSION,
  EmbeddingError,
  assertVector,
  type EmbeddingProvider,
  type EmbeddingResult,
} from "./embeddings";

/**
 * Voyage AI embeddings (https://docs.voyageai.com/reference/embeddings-api, read 2026-12-13):
 * POST /v1/embeddings { input[], model, input_type, output_dimension } → { data[{embedding,index}], usage }.
 * Limits for voyage-4-lite: 1,000 texts and 1M tokens per request; we send at most BATCH_SIZE texts.
 *
 * Retries 429 / 5xx / network errors / timeouts a few times with exponential backoff and jitter. Never logs
 * or returns input text or response bodies.
 */
export const VOYAGE_BATCH_SIZE = 128;
const RETRY_DELAYS_MS = [1000, 2000, 4000];

export interface VoyageOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  baseUrl?: string;
  /** Test seams. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

interface VoyageResponse {
  data?: { embedding?: unknown; index?: unknown }[];
  usage?: { total_tokens?: unknown };
  model?: unknown;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface VoyageEmbeddingProvider extends EmbeddingProvider {
  /** Several queries in one request (evaluation and spot-check tooling; respects low rate limits). */
  embedQueries(texts: string[]): Promise<EmbeddingResult>;
}

export function createVoyageEmbeddingProvider(opts: VoyageOptions): VoyageEmbeddingProvider {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const url = `${opts.baseUrl ?? "https://api.voyageai.com"}/v1/embeddings`;

  async function callOnce(input: string[], inputType: "document" | "query"): Promise<VoyageResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          input,
          model: opts.model,
          input_type: inputType,
          output_dimension: EMBEDDING_DIMENSION,
          truncation: true,
        }),
        signal: controller.signal,
      });
    } catch {
      // Network failure or timeout (abort). The underlying error can contain the URL only, but stays out anyway.
      throw new EmbeddingError("unavailable", true);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      try {
        return (await res.json()) as VoyageResponse;
      } catch {
        throw new EmbeddingError("bad_response", true, res.status);
      }
    }
    // Drain without reading into an error: the body may echo our input.
    await res.body?.cancel().catch(() => {});
    if (res.status === 429) throw new EmbeddingError("rate_limited", true, 429);
    if (res.status === 408 || res.status >= 500) throw new EmbeddingError("unavailable", true, res.status);
    // 401/403: wrong or revoked key. Retryable at the job level so documents recover once the key is fixed.
    if (res.status === 401 || res.status === 403) throw new EmbeddingError("auth", true, res.status);
    throw new EmbeddingError("bad_request", false, res.status);
  }

  async function call(input: string[], inputType: "document" | "query"): Promise<EmbeddingResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        const body = await callOnce(input, inputType);
        return parse(body, input.length);
      } catch (err) {
        const e = err as EmbeddingError;
        const delay = RETRY_DELAYS_MS[attempt];
        // Only short-lived problems are retried here; auth/bad requests go straight back to the caller.
        const quickRetry = e.code === "unavailable" || e.code === "rate_limited";
        if (!quickRetry || delay === undefined) throw err;
        await sleep(delay + Math.floor(random() * 250));
      }
    }
  }

  function parse(body: VoyageResponse, expected: number): EmbeddingResult {
    const data = body.data;
    if (!Array.isArray(data) || data.length !== expected) throw new EmbeddingError("bad_response", false);
    const vectors: number[][] = new Array(expected);
    for (const item of data) {
      const i = item.index;
      if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= expected || vectors[i]) {
        throw new EmbeddingError("bad_response", false);
      }
      assertVector(item.embedding);
      vectors[i] = item.embedding;
    }
    const tokens = Number(body.usage?.total_tokens ?? 0);
    return {
      vectors,
      totalTokens: Number.isFinite(tokens) ? tokens : 0,
      model: opts.model,
    };
  }

  return {
    model: opts.model,

    async embedDocuments(texts) {
      const vectors: number[][] = [];
      let totalTokens = 0;
      for (let i = 0; i < texts.length; i += VOYAGE_BATCH_SIZE) {
        const r = await call(texts.slice(i, i + VOYAGE_BATCH_SIZE), "document");
        vectors.push(...r.vectors);
        totalTokens += r.totalTokens;
      }
      return { vectors, totalTokens, model: opts.model };
    },

    async embedQuery(text) {
      const r = await call([text], "query");
      return { vector: r.vectors[0]!, totalTokens: r.totalTokens, model: opts.model };
    },

    async embedQueries(texts) {
      const vectors: number[][] = [];
      let totalTokens = 0;
      for (let i = 0; i < texts.length; i += VOYAGE_BATCH_SIZE) {
        const r = await call(texts.slice(i, i + VOYAGE_BATCH_SIZE), "query");
        vectors.push(...r.vectors);
        totalTokens += r.totalTokens;
      }
      return { vectors, totalTokens, model: opts.model };
    },
  };
}
