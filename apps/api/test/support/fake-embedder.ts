import { createHash } from "node:crypto";
import { EMBEDDING_DIMENSION, EmbeddingError, type EmbeddingProvider } from "../../src/ai/embeddings";

/**
 * Deterministic stand-in for Voyage in tests (no network, no key). Each word is hashed to a few positions of
 * a 1024-number vector and the vector is normalised, so texts sharing words point in similar directions:
 * enough to test ranking, thresholds and isolation without a real model.
 */
const STOP = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "and",
  "or",
  "in",
  "on",
  "for",
  "is",
  "are",
  "do",
  "i",
  "my",
]);

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w));
}

export function fakeVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSION).fill(0);
  for (const w of words(text)) {
    const h = createHash("sha256").update(w).digest();
    for (let k = 0; k < 3; k++) v[h.readUInt16BE(k * 2) % EMBEDDING_DIMENSION]! += 1;
  }
  // A small constant component keeps every vector non-zero (cosine is undefined for a zero vector).
  v[0]! += 0.01;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

export class FakeEmbedder implements EmbeddingProvider {
  readonly model: string;
  calls: { kind: "documents" | "query"; count: number }[] = [];
  /** Errors to throw on the next calls, in order. */
  failures: EmbeddingError[] = [];

  constructor(model = "fake-embed-1") {
    this.model = model;
  }

  failNext(...errors: EmbeddingError[]) {
    this.failures.push(...errors);
    return this;
  }

  private maybeFail() {
    const e = this.failures.shift();
    if (e) throw e;
  }

  async embedDocuments(texts: string[]) {
    this.calls.push({ kind: "documents", count: texts.length });
    this.maybeFail();
    return { vectors: texts.map(fakeVector), totalTokens: texts.join(" ").length / 4, model: this.model };
  }

  async embedQuery(text: string) {
    this.calls.push({ kind: "query", count: 1 });
    this.maybeFail();
    return { vector: fakeVector(text), totalTokens: Math.ceil(text.length / 4), model: this.model };
  }
}

export const unavailable = () => new EmbeddingError("unavailable", true, 503);
export const badRequest = () => new EmbeddingError("bad_request", false, 400);

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
