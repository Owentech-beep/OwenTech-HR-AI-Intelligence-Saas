import { describe, expect, it } from "vitest";
import {
  bodyFontSize,
  isHeadingLine,
  itemsToLines,
  linesToBlocks,
  removeRunningHeadersFooters,
  type PdfLine,
} from "./pdf-layout";
import { isPageNumberLine } from "./blocks";

const line = (text: string, y: number, fontSize = 11): PdfLine => ({ text, y, fontSize });

describe("itemsToLines", () => {
  it("joins items until an end-of-line marker or a new baseline", () => {
    const lines = itemsToLines([
      { str: "1. Leave", fontSize: 18, y: 750, hasEOL: false },
      { str: " Policy", fontSize: 18, y: 750, hasEOL: false },
      { str: "", fontSize: 11, y: 720, hasEOL: true },
      { str: "Employees get leave.", fontSize: 11, y: 720, hasEOL: true },
      { str: "Second line", fontSize: 11, y: 705, hasEOL: false },
      { str: "Third line", fontSize: 11, y: 690, hasEOL: false },
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      "1. Leave Policy",
      "Employees get leave.",
      "Second line",
      "Third line",
    ]);
    expect(lines[0]!.fontSize).toBe(18);
  });
});

describe("isPageNumberLine", () => {
  it.each(["3", "Page 3", "page 3 of 12", "3/12", "- 3 -"])("%s is a page number", (s) => {
    expect(isPageNumberLine(s)).toBe(true);
  });
  it.each(["3 days of leave", "Section 3", "Page 3 covers overtime"])("%s is not", (s) => {
    expect(isPageNumberLine(s)).toBe(false);
  });
});

describe("removeRunningHeadersFooters", () => {
  it("drops lines repeated at the top/bottom of most pages and page numbers", () => {
    const pages = [1, 2, 3, 4].map((n) => [
      line("Acme Synthetic (Pty) Ltd — Confidential", 820),
      line(`Body text unique to page ${n}.`, 700),
      line(`Page ${n} of 4`, 30),
    ]);
    const cleaned = removeRunningHeadersFooters(pages);
    expect(cleaned.map((p) => p.map((l) => l.text))).toEqual([
      ["Body text unique to page 1."],
      ["Body text unique to page 2."],
      ["Body text unique to page 3."],
      ["Body text unique to page 4."],
    ]);
  });
  it("keeps per-page headings that differ only by number", () => {
    const pages = [1, 2, 3, 4].map((n) => [
      line(`Section ${n}`, 820),
      line(`Body ${"text ".repeat(n)}`, 700),
    ]);
    expect(removeRunningHeadersFooters(pages).flat()).toHaveLength(8);
  });
  it("keeps everything on short documents (too few pages to tell)", () => {
    const pages = [
      [line("Header", 820), line("Body", 700)],
      [line("Header", 820), line("Body two", 700)],
    ];
    expect(removeRunningHeadersFooters(pages)).toEqual(pages);
  });
});

describe("headings and paragraphs", () => {
  it("detects body size and larger/numbered/caps headings", () => {
    const pages = [[line("Big Title", 800, 18), line("x".repeat(500), 780), line("y".repeat(500), 765)]];
    expect(bodyFontSize(pages)).toBe(11);
    expect(isHeadingLine(line("Big Title", 0, 18), 11)).toBe(true);
    expect(isHeadingLine(line("3. Annual leave", 0, 11), 11)).toBe(true);
    expect(isHeadingLine(line("SICK LEAVE", 0, 11), 11)).toBe(true);
    expect(isHeadingLine(line("1. Submit the form.", 0, 11), 11)).toBe(false);
    expect(isHeadingLine(line("Employees may take leave", 0, 11), 11)).toBe(false);
  });

  it("builds paragraphs from close lines, splits on gaps and re-joins hyphenated words", () => {
    const blocks = linesToBlocks([
      [
        line("Leave Policy", 800, 16),
        line("Employees accrue annu-", 770),
        line("al leave monthly.", 755),
        line("A new paragraph after a gap.", 700),
      ],
      [line("Second page text.", 800)],
    ]);
    expect(blocks).toEqual([
      { kind: "heading", text: "Leave Policy", page: 1 },
      { kind: "paragraph", text: "Employees accrue annual leave monthly.", page: 1 },
      { kind: "paragraph", text: "A new paragraph after a gap.", page: 1 },
      { kind: "paragraph", text: "Second page text.", page: 2 },
    ]);
  });
});
