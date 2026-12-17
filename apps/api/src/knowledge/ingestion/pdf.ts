import { extractTextItems, getDocumentProxy } from "unpdf";
import { IngestionError } from "./errors";
import type { ExtractedDocument } from "./blocks";
import { itemsToLines, linesToBlocks, removeRunningHeadersFooters } from "./pdf-layout";

/**
 * PDF text extraction with unpdf (pdf.js 5, which no longer compiles font programs with eval/new Function).
 * No system fonts, no console noise; the document is torn down after use. Encrypted → `encrypted`; anything
 * pdf.js can't open → `corrupt`.
 *
 * `signal` (the worker's timeout): when it fires, the document is destroyed, so pdf.js stops parsing instead of
 * running on in the background after the job has given up (security review L2, T8). Aborting rejects with
 * `timeout`.
 */
export async function extractPdf(
  buf: Buffer,
  opts: { maxPages: number; signal?: AbortSignal },
): Promise<ExtractedDocument> {
  const { signal } = opts;
  if (signal?.aborted) throw new IngestionError("timeout");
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

  const stop = () => void pdf.loadingTask.destroy().catch(() => {});
  signal?.addEventListener("abort", stop, { once: true });
  try {
    if (signal?.aborted) throw new IngestionError("timeout");
    if (pdf.numPages > opts.maxPages) throw new IngestionError("too_many_pages");
    // One page at a time, giving Node's timers a turn between pages: pdf.js's in-process parsing otherwise runs
    // as one unbroken chain of promise callbacks, so the worker's timeout couldn't even fire until it finished.
    const items: Awaited<ReturnType<typeof extractTextItems>>["items"] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (signal?.aborted) throw new IngestionError("timeout");
      try {
        items.push(...(await extractTextItems(pdf, { pages: [page] })).items);
      } catch {
        throw new IngestionError(signal?.aborted ? "timeout" : "corrupt");
      }
    }
    const pages = removeRunningHeadersFooters(items.map((pageItems) => itemsToLines(pageItems)));
    return { pageCount: pdf.numPages, blocks: linesToBlocks(pages) };
  } finally {
    signal?.removeEventListener("abort", stop);
    await pdf.loadingTask.destroy().catch(() => {});
  }
}
