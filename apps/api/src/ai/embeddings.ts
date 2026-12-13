/**
 * Embedding provider adapter (Technical Spec §8.4, ADR-006). Business logic depends on this interface only, so
 * the provider (Voyage today) can be replaced. Implementations must never log the texts they embed.
 */

/** Fixed by the database column document_chunks.embedding vector(1024) (migration 0009, ADR-006). */
export const EMBEDDING_DIMENSION = 1024;

export interface EmbeddingResult {
  /** One vector per input text, in input order, each exactly EMBEDDING_DIMENSION numbers. */
  vectors: number[][];
  /** Tokens the provider billed for the call (for cost reporting). */
  totalTokens: number;
  /** The model that produced the vectors, stored with each chunk. */
  model: string;
}

export interface EmbeddingProvider {
  readonly model: string;
  /** Embeds document passages (batched internally). */
  embedDocuments(texts: string[]): Promise<EmbeddingResult>;
  /** Embeds one search query. */
  embedQuery(text: string): Promise<{ vector: number[]; totalTokens: number; model: string }>;
}

/**
 * Embedding failed. `retryable` = worth trying again later (network, timeout, 429, 5xx, bad key that may be
 * fixed). The message is fixed text plus an HTTP status at most: never provider response bodies, which could
 * echo input text.
 */
export class EmbeddingError extends Error {
  constructor(
    readonly code:
      "unavailable" | "rate_limited" | "auth" | "bad_request" | "bad_response" | "not_configured",
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(`embedding provider error: ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "EmbeddingError";
  }
}

/** Checks a vector's shape before it goes anywhere near the database. */
export function assertVector(v: unknown): asserts v is number[] {
  if (
    !Array.isArray(v) ||
    v.length !== EMBEDDING_DIMENSION ||
    !v.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    throw new EmbeddingError("bad_response", false);
  }
}

/** pgvector text form: "[0.1,0.2,...]". Only ever built from vectors that passed assertVector. */
export function toPgVector(v: number[]): string {
  assertVector(v);
  return `[${v.join(",")}]`;
}

/** Used where no key is configured: every call fails with a clear, non-secret reason. */
export const unconfiguredEmbeddingProvider: EmbeddingProvider = {
  model: "none",
  embedDocuments: () => Promise.reject(new EmbeddingError("not_configured", false)),
  embedQuery: () => Promise.reject(new EmbeddingError("not_configured", false)),
};
