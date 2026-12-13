import { describe, expect, it } from "vitest";
import { chunkBlocks, estimateTokens, splitLongText } from "./chunker";
import type { TextBlock } from "./blocks";

const sentence = (i: number, topic = "leave") =>
  `Sentence ${i} of the ${topic} section describes a rule employees follow at work.`; // ~80 chars ≈ 20 tokens

const para = (from: number, count: number, page: number | null = 1, topic = "leave"): TextBlock => ({
  kind: "paragraph",
  text: Array.from({ length: count }, (_, i) => sentence(from + i, topic)).join(" "),
  page,
});

const opts = { minTokens: 500, maxTokens: 800, overlapTokens: 80 };

describe("estimateTokens", () => {
  it("is about four characters per token, never zero", () => {
    expect(estimateTokens("")).toBe(1);
    expect(estimateTokens("a".repeat(400))).toBe(100);
  });
});

describe("splitLongText", () => {
  it("keeps short text whole", () => {
    expect(splitLongText("Short text.", 100)).toEqual(["Short text."]);
  });
  it("splits at sentence boundaries and every piece fits", () => {
    const text = Array.from({ length: 100 }, (_, i) => sentence(i)).join(" ");
    const pieces = splitLongText(text, 200);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(estimateTokens(p)).toBeLessThanOrEqual(200);
    expect(pieces.join(" ")).toBe(text);
  });
  it("hard-splits a single enormous word", () => {
    const pieces = splitLongText("x".repeat(10_000), 100);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(400);
    expect(pieces.join("")).toBe("x".repeat(10_000));
  });
});

describe("chunkBlocks", () => {
  it("returns nothing for no blocks", () => {
    expect(chunkBlocks([], opts)).toEqual([]);
  });

  it("keeps a small document in one chunk with its section and page", () => {
    const chunks = chunkBlocks([{ kind: "heading", text: "Annual leave", page: 2 }, para(1, 5, 2)], opts);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ index: 0, pageNumber: 2, sectionTitle: "Annual leave" });
    expect(chunks[0]!.text.startsWith("Annual leave\n")).toBe(true);
  });

  it("every chunk stays within the maximum, and indexes are sequential", () => {
    const blocks: TextBlock[] = [];
    for (let p = 1; p <= 20; p++) blocks.push(para(p * 100, 12, p));
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.length).toBeGreaterThan(3);
    chunks.forEach((c, i) => {
      expect(c.index).toBe(i);
      expect(c.tokenCount).toBeLessThanOrEqual(800);
      expect(c.tokenCount).toBe(estimateTokens(c.text));
    });
    // All but the last are at least the minimum size.
    for (const c of chunks.slice(0, -1)) expect(c.tokenCount).toBeGreaterThanOrEqual(400);
  });

  it("carries a small overlap from one chunk into the next", () => {
    const blocks: TextBlock[] = [];
    for (let p = 1; p <= 14; p++) blocks.push(para(p * 100, 4, p)); // ~78 tokens per paragraph
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.length).toBeGreaterThan(1);
    const lastParaOfFirst = chunks[0]!.text.split("\n").at(-1)!;
    expect(chunks[1]!.text.startsWith(lastParaOfFirst)).toBe(true);
    expect(estimateTokens(lastParaOfFirst)).toBeLessThanOrEqual(80);
  });

  it("records the page where the chunk's own text starts, not the overlap's page", () => {
    const blocks: TextBlock[] = [];
    for (let p = 1; p <= 14; p++) blocks.push(para(p * 100, 4, p));
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.length).toBeGreaterThan(1);
    // Chunk 2 begins with overlap from an earlier page, but its first own paragraph is on a later page.
    const second = chunks[1]!;
    const firstOwnPage = Number(/Sentence (\d+)00 /.exec(second.text.split("\n")[1]!)![1]);
    expect(second.pageNumber).toBe(firstOwnPage);
  });

  it("starts a new chunk at a new section once the minimum is reached, without cross-section overlap", () => {
    const blocks: TextBlock[] = [
      { kind: "heading", text: "Leave", page: 1 },
      para(1, 30, 1), // ~600 tokens: over the minimum
      { kind: "heading", text: "Overtime", page: 3 },
      para(100, 5, 3, "overtime"),
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.sectionTitle).toBe("Leave");
    expect(chunks[1]!.sectionTitle).toBe("Overtime");
    expect(chunks[1]!.text.startsWith("Overtime")).toBe(true);
    expect(chunks[1]!.text).not.toContain("leave section");
  });

  it("merges short sections that are below the minimum", () => {
    const blocks: TextBlock[] = [
      { kind: "heading", text: "A", page: 1 },
      para(1, 2, 1),
      { kind: "heading", text: "B", page: 1 },
      para(10, 2, 1),
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.sectionTitle).toBe("A");
  });

  it("splits one very long paragraph into several bounded chunks", () => {
    const chunks = chunkBlocks([para(1, 200, 4)], opts);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.tokenCount).toBeLessThanOrEqual(800);
      expect(c.pageNumber).toBe(4);
    }
  });

  it("keeps DOCX chunks page-less", () => {
    const chunks = chunkBlocks([para(1, 3, null)], opts);
    expect(chunks[0]!.pageNumber).toBeNull();
  });
});
