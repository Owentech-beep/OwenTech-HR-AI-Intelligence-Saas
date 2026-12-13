import { cleanText, isPageNumberLine, type TextBlock } from "./blocks";

/**
 * Pure layout helpers for PDF text (no parser here, so they are unit-tested directly):
 * text items → lines → running headers/footers removed → headings and paragraphs with page numbers.
 */

export interface PdfTextItem {
  str: string;
  fontSize: number;
  /** Baseline in PDF space (origin bottom-left: larger y = higher on the page). */
  y: number;
  hasEOL: boolean;
}

export interface PdfLine {
  text: string;
  fontSize: number;
  y: number;
}

export function itemsToLines(items: PdfTextItem[]): PdfLine[] {
  const lines: PdfLine[] = [];
  let text = "";
  let size = 0;
  let y: number | null = null;
  const flush = () => {
    const t = cleanText(text);
    if (t) lines.push({ text: t, fontSize: size, y: y ?? 0 });
    text = "";
    size = 0;
    y = null;
  };
  for (const it of items) {
    // A new baseline without an explicit end-of-line marker still starts a new line.
    if (y !== null && it.str && Math.abs(it.y - y) > Math.max(2, (size || it.fontSize) * 0.5)) flush();
    if (it.str) {
      if (y === null) y = it.y;
      text += it.str;
      size = Math.max(size, it.fontSize);
    }
    if (it.hasEOL) flush();
  }
  flush();
  return lines;
}

// Exact (case-insensitive) match only: page numbers are removed separately, and normalising digits would
// also delete legitimate per-page headings such as "Section 3" / "Section 4".
const headerKey = (t: string) => t.trim().toLowerCase();

/**
 * Drops page-number lines, and lines that repeat at the top or bottom of most pages (running headers and
 * footers such as the company name or "Confidential"), which would otherwise pollute every chunk.
 */
export function removeRunningHeadersFooters(pages: PdfLine[][]): PdfLine[][] {
  const cleaned = pages.map((p) => p.filter((l) => !isPageNumberLine(l.text)));
  if (cleaned.length < 3) return cleaned;

  const counts = new Map<string, number>();
  for (const p of cleaned) {
    const edges = new Set([...p.slice(0, 2), ...p.slice(-2)].map((l) => headerKey(l.text)));
    for (const k of edges) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(cleaned.length * 0.6));
  const repeated = new Set([...counts].filter(([, n]) => n >= threshold).map(([k]) => k));
  if (repeated.size === 0) return cleaned;
  return cleaned.map((p) =>
    p.filter((l, i) => !((i < 2 || i >= p.length - 2) && repeated.has(headerKey(l.text)))),
  );
}

/** The most common font size, weighted by characters: the body text size. */
export function bodyFontSize(pages: PdfLine[][]): number {
  const weight = new Map<number, number>();
  for (const p of pages) {
    for (const l of p) {
      const k = Math.round(l.fontSize * 2) / 2;
      weight.set(k, (weight.get(k) ?? 0) + l.text.length);
    }
  }
  let best = 0;
  let bestWeight = -1;
  for (const [k, w] of weight) {
    if (w > bestWeight) {
      best = k;
      bestWeight = w;
    }
  }
  return best;
}

export function isHeadingLine(line: PdfLine, bodySize: number): boolean {
  const t = line.text;
  if (t.length < 2 || t.length > 120 || !/\p{L}/u.test(t)) return false;
  const endsLikeSentence = /[.;:,]$/.test(t);
  if (bodySize > 0 && line.fontSize >= bodySize * 1.15 && !endsLikeSentence) return true;
  const letters = t.replace(/[^\p{L}]/gu, "");
  if (
    t.length <= 80 &&
    letters.length >= 3 &&
    letters === letters.toUpperCase() &&
    letters !== letters.toLowerCase()
  ) {
    return true;
  }
  // Numbered section headings: "3. Annual leave", "4.2 Sick leave" (but not "1. Submit the form.").
  return t.length <= 80 && /^\d+(\.\d+)*\.?\s+\p{Lu}/u.test(t) && !endsLikeSentence;
}

function joinLine(paragraph: string, next: string): string {
  // Re-join words hyphenated across a line break ("annu-" + "al" → "annual").
  if (/\p{L}-$/u.test(paragraph) && /^\p{Ll}/u.test(next)) return paragraph.slice(0, -1) + next;
  return `${paragraph} ${next}`;
}

export function linesToBlocks(pages: PdfLine[][]): TextBlock[] {
  const body = bodyFontSize(pages);
  const blocks: TextBlock[] = [];
  pages.forEach((lines, index) => {
    const page = index + 1;
    let para: string | null = null;
    let prev: PdfLine | null = null;
    const flush = () => {
      if (para) blocks.push({ kind: "paragraph", text: para, page });
      para = null;
    };
    for (const line of lines) {
      if (isHeadingLine(line, body)) {
        flush();
        blocks.push({ kind: "heading", text: line.text, page });
        prev = line;
        continue;
      }
      const gap = prev ? prev.y - line.y : 0;
      const newParagraph = !para || !prev || gap > Math.max(prev.fontSize, line.fontSize) * 1.8 || gap < -1;
      if (newParagraph) {
        flush();
        para = line.text;
      } else {
        para = joinLine(para!, line.text);
      }
      prev = line;
    }
    flush();
  });
  return blocks;
}
