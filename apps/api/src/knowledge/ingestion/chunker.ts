import type { TextBlock } from "./blocks";

/**
 * Splits extracted blocks into retrieval chunks (Technical Spec §8.1 step 7, M3 plan §4 "Chunks").
 *
 * * Target 500–800 tokens per chunk with ~80 tokens of overlap carried from the previous chunk.
 * * A new section starts a new chunk once the current one has reached the minimum, so chunks rarely mix
 *   two policies; each chunk records the section heading and page where its own (non-overlap) text starts.
 * * Paragraphs longer than the maximum are split at sentence boundaries, then at word boundaries.
 * * Token counts are ESTIMATES (≈4 characters per token) until M4 records the embedding provider's counts.
 */

export interface ChunkOptions {
  minTokens: number;
  maxTokens: number;
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { minTokens: 500, maxTokens: 800, overlapTokens: 80 };

export interface Chunk {
  index: number;
  text: string;
  tokenCount: number;
  pageNumber: number | null;
  sectionTitle: string | null;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

interface Unit {
  text: string;
  tokens: number;
  page: number | null;
  section: string | null;
}

/** Sentence split, then hard word-boundary split for anything still too long. */
export function splitLongText(text: string, maxTokens: number): string[] {
  if (estimateTokens(text) <= maxTokens) return [text];
  const sentences = text
    .match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)
    ?.map((s) => s.trim())
    .filter(Boolean) ?? [text];
  const out: string[] = [];
  let current = "";
  const push = () => {
    if (current) out.push(current);
    current = "";
  };
  for (const sentence of sentences) {
    const pieces = estimateTokens(sentence) <= maxTokens ? [sentence] : splitWords(sentence, maxTokens);
    for (const piece of pieces) {
      const candidate = current ? `${current} ${piece}` : piece;
      if (estimateTokens(candidate) > maxTokens) {
        push();
        current = piece;
      } else {
        current = candidate;
      }
    }
  }
  push();
  return out;
}

function splitWords(text: string, maxTokens: number): string[] {
  const maxChars = maxTokens * 4;
  const out: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    // A single "word" longer than a chunk (e.g. a long URL or table run) is cut by characters.
    const parts = word.length > maxChars ? (word.match(new RegExp(`.{1,${maxChars}}`, "g")) ?? []) : [word];
    for (const part of parts) {
      const candidate = current ? `${current} ${part}` : part;
      if (candidate.length > maxChars) {
        if (current) out.push(current);
        current = part;
      } else {
        current = candidate;
      }
    }
  }
  if (current) out.push(current);
  return out;
}

export function chunkBlocks(blocks: TextBlock[], options: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const { minTokens, maxTokens, overlapTokens } = options;
  const chunks: Chunk[] = [];
  let section: string | null = null;
  let current: Unit[] = [];
  /** Units copied from the previous chunk as overlap: they don't count as the chunk's own start. */
  let overlapCount = 0;

  const tokensOf = (units: Unit[]) => estimateTokens(units.map((u) => u.text).join("\n"));

  const emit = () => {
    if (current.length <= overlapCount) return; // nothing new since the overlap
    const own = current[overlapCount]!;
    const text = current.map((u) => u.text).join("\n");
    chunks.push({
      index: chunks.length,
      text,
      tokenCount: estimateTokens(text),
      pageNumber: own.page,
      sectionTitle: own.section,
    });
    // Carry the tail (whole units, up to overlapTokens) into the next chunk.
    const tail: Unit[] = [];
    let t = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      const u = current[i]!;
      if (t + u.tokens > overlapTokens) break;
      tail.unshift(u);
      t += u.tokens;
    }
    current = tail;
    overlapCount = tail.length;
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      if (tokensOf(current) >= minTokens) emit();
      // Starting a new section: don't carry the previous section's text into it as overlap.
      if (current.length === overlapCount) {
        current = [];
        overlapCount = 0;
      }
      section = block.text.slice(0, 300);
    }
    for (const piece of splitLongText(block.text, maxTokens - overlapTokens)) {
      const unit: Unit = { text: piece, tokens: estimateTokens(piece), page: block.page, section };
      if (current.length > overlapCount && tokensOf([...current, unit]) > maxTokens) emit();
      // Overlap plus a unit that still doesn't fit: drop the overlap rather than exceed the maximum.
      if (tokensOf([...current, unit]) > maxTokens) {
        current = [];
        overlapCount = 0;
      }
      current.push(unit);
    }
  }
  emit();
  return chunks;
}
