import { createHash } from "node:crypto";
import type { KnowledgeMimeType } from "@owentech/shared";
import { IngestionError } from "./errors";
import type { ExtractedDocument } from "./blocks";
import { isEncryptedOfficeFile, sniff } from "./file-type";
import { extractPdf } from "./pdf";
import { extractDocx } from "./docx";
import { countSaIdNumbers } from "./sensitive";
import { chunkBlocks, DEFAULT_CHUNK_OPTIONS, type Chunk, type ChunkOptions } from "./chunker";

export interface IngestionLimits {
  maxBytes: number;
  maxPages: number;
  maxChunks: number;
  /** Not a limit: the worker's timeout. When it fires, PDF parsing is stopped (security review L2). */
  signal?: AbortSignal;
}

export interface ProcessedDocument {
  sha256: string;
  pageCount: number | null;
  chunks: Chunk[];
}

/** Below this many characters of text the file is treated as having no extractable text (e.g. scanned). */
const MIN_TEXT_CHARS = 20;

/** Checks the bytes match the declared type, then extracts text. Throws IngestionError with a safe code. */
export async function extractDocument(
  buf: Buffer,
  mimeType: KnowledgeMimeType,
  limits: Pick<IngestionLimits, "maxBytes" | "maxPages" | "signal">,
): Promise<ExtractedDocument> {
  if (buf.length > limits.maxBytes) throw new IngestionError("file_too_large");
  if (buf.length === 0) throw new IngestionError("corrupt");
  const kind = sniff(buf);

  if (mimeType === "application/pdf") {
    if (kind !== "pdf") throw new IngestionError("type_mismatch");
    return extractPdf(buf, { maxPages: limits.maxPages, signal: limits.signal });
  }
  if (kind === "cfb") {
    throw new IngestionError(isEncryptedOfficeFile(buf) ? "encrypted" : "type_mismatch");
  }
  if (kind !== "zip") throw new IngestionError("type_mismatch");
  return extractDocx(buf, { maxPages: limits.maxPages });
}

/**
 * The whole CPU-side pipeline for one file: hash → validate/extract → no-text check → sensitive-data guard →
 * chunk. No database or network access, so it is unit-tested end to end with generated files.
 */
export async function processDocument(
  buf: Buffer,
  mimeType: KnowledgeMimeType,
  limits: IngestionLimits,
  chunkOptions: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): Promise<ProcessedDocument> {
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const extracted = await extractDocument(buf, mimeType, limits);

  const totalChars = extracted.blocks.reduce((n, b) => n + b.text.length, 0);
  if (totalChars < MIN_TEXT_CHARS) throw new IngestionError("no_text");
  if (extracted.blocks.some((b) => countSaIdNumbers(b.text) > 0)) {
    throw new IngestionError("sensitive_id_numbers");
  }

  const chunks = chunkBlocks(extracted.blocks, chunkOptions);
  if (chunks.length === 0) throw new IngestionError("no_text");
  if (chunks.length > limits.maxChunks) throw new IngestionError("too_many_chunks");
  return { sha256, pageCount: extracted.pageCount, chunks };
}
