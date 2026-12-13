import mammoth from "mammoth";
import { IngestionError } from "./errors";
import { cleanText, type ExtractedDocument, type TextBlock } from "./blocks";
import { inspectZip, type ZipLimits, DEFAULT_ZIP_LIMITS } from "./file-type";

const CONTENT_TYPES = "[Content_Types].xml";
const MAIN_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

/**
 * Checks the ZIP package is a plain Word document: bounded sizes (inspectZip), the main document part is
 * present and of the .docx type, and there is no macro project (a renamed .docm is rejected).
 */
export function validateDocxPackage(buf: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): void {
  const { names, kept } = inspectZip(buf, [CONTENT_TYPES], limits);
  const contentTypes = kept.get(CONTENT_TYPES)?.toString("utf8");
  if (!contentTypes || !names.includes("word/document.xml")) throw new IngestionError("type_mismatch");
  if (
    /macroEnabled/i.test(contentTypes) ||
    names.some((n) => /vbaProject\.bin$/i.test(n) || /vbaData\.xml$/i.test(n))
  ) {
    throw new IngestionError("macro_enabled");
  }
  if (!contentTypes.includes(MAIN_DOCX)) throw new IngestionError("type_mismatch");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Turns mammoth's HTML into blocks. Mammoth emits a small, well-formed tag set (h1–h6, p, li, table cells,
 * inline formatting), so a block-level scan is enough; inline tags are stripped and entities decoded.
 */
export function htmlToBlocks(html: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  const re = /<(h[1-6]|p|li|td|th|caption)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const m of html.matchAll(re)) {
    const tag = m[1]!.toLowerCase();
    const text = cleanText(decodeEntities(m[2]!.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " ")));
    if (!text) continue;
    blocks.push({ kind: tag.startsWith("h") ? "heading" : "paragraph", text, page: null });
  }
  return blocks;
}

/** DOCX has no fixed pages, so its size is capped by characters instead (≈ maxPages × 6,000). */
export async function extractDocx(
  buf: Buffer,
  opts: { maxPages: number; zipLimits?: ZipLimits },
): Promise<ExtractedDocument> {
  validateDocxPackage(buf, opts.zipLimits);
  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer: buf },
      {
        // Images are not needed and would otherwise be inlined as base64.
        convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
        ignoreEmptyParagraphs: true,
      },
    );
    html = result.value;
  } catch {
    throw new IngestionError("corrupt");
  }
  const blocks = htmlToBlocks(html);
  const chars = blocks.reduce((n, b) => n + b.text.length, 0);
  if (chars > opts.maxPages * 6000) throw new IngestionError("too_many_pages");
  return { pageCount: null, blocks };
}
