import { extractTextItems, getDocumentProxy } from "unpdf";
import { IngestionError } from "./errors";
import type { ExtractedDocument } from "./blocks";
import { itemsToLines, linesToBlocks, removeRunningHeadersFooters } from "./pdf-layout";

/**
 * PDF text extraction with unpdf (pdf.js 5, which no longer compiles font programs with eval/new Function).
 * No system fonts, no console noise; the document is torn down after use. Encrypted → `encrypted`; anything
 * pdf.js can't open → `corrupt`.
 */
export async function extractPdf(buf: Buffer, opts: { maxPages: number }): Promise<ExtractedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf), {
      verbosity: 0,
      useSystemFonts: false,
    });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "PasswordException")
      throw new IngestionError("encrypted");
    throw new IngestionError("corrupt");
  }

  try {
    if (pdf.numPages > opts.maxPages) throw new IngestionError("too_many_pages");
    let items: Awaited<ReturnType<typeof extractTextItems>>["items"];
    try {
      ({ items } = await extractTextItems(pdf));
    } catch {
      throw new IngestionError("corrupt");
    }
    const pages = removeRunningHeadersFooters(items.map((pageItems) => itemsToLines(pageItems)));
    return { pageCount: pdf.numPages, blocks: linesToBlocks(pages) };
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}
