import { inflateRawSync } from "node:zlib";
import { IngestionError } from "./errors";

/**
 * File-signature ("magic bytes") checks and a defensive ZIP reader for DOCX (Technical Spec §12).
 * The declared MIME type is never trusted on its own: the bytes must agree.
 */

export type Sniffed = "pdf" | "zip" | "cfb" | "unknown";

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export function sniff(buf: Buffer): Sniffed {
  // PDF readers accept the header anywhere in the first 1 KB.
  if (buf.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (buf.length >= 4 && buf.readUInt32LE(0) === ZIP_LOCAL) return "zip";
  // OLE compound file: legacy .doc, or an encrypted/password-protected .docx.
  if (buf.length >= 8 && buf.subarray(0, 8).equals(CFB_MAGIC)) return "cfb";
  return "unknown";
}

/** An encrypted Office file is a compound file with an "EncryptionInfo" stream (name stored as UTF-16LE). */
export function isEncryptedOfficeFile(buf: Buffer): boolean {
  return buf.includes(Buffer.from("EncryptionInfo", "utf16le"));
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  /** Per entry, above 1 MB: uncompressed / compressed may not exceed this. */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 2000,
  maxTotalUncompressedBytes: 50 * 1024 * 1024,
  maxRatio: 100,
};

export interface ZipInspection {
  names: string[];
  /** Decompressed bytes of the entries asked for in `keep`. */
  kept: Map<string, Buffer>;
}

/**
 * Reads the ZIP central directory and actually inflates every entry with a hard output cap, so a "zip bomb"
 * that lies about its sizes is caught before the DOCX parser (which trusts the ZIP) ever sees it.
 * Rejects ZIP64, encrypted entries, unknown compression methods and out-of-bounds offsets.
 */
export function inspectZip(
  buf: Buffer,
  keep: string[],
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): ZipInspection {
  const corrupt = () => new IngestionError("corrupt");
  const bomb = () => new IngestionError("zip_bomb");

  // End of central directory: 22 bytes + up to 64 KB comment, searched from the end.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw corrupt();

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bomb(); // ZIP64
  if (entryCount > limits.maxEntries) throw bomb();
  if (cdOffset + cdSize > eocd) throw corrupt();

  const names: string[] = [];
  const kept = new Map<string, Buffer>();
  const keepSet = new Set(keep);
  let declaredTotal = 0;
  let p = cdOffset;

  for (let n = 0; n < entryCount; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== ZIP_CENTRAL) throw corrupt();
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > buf.length) throw corrupt();
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x1) throw new IngestionError("encrypted");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) throw bomb();
    declaredTotal += uncompressedSize;
    if (declaredTotal > limits.maxTotalUncompressedBytes) throw bomb();
    if (uncompressedSize > 1024 * 1024 && uncompressedSize > compressedSize * limits.maxRatio) throw bomb();
    names.push(name);

    // Local header: 30 bytes + its own name/extra lengths, then the compressed data.
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL) throw corrupt();
    const dataStart =
      localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) throw corrupt();
    const data = buf.subarray(dataStart, dataEnd);

    let out: Buffer;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) throw corrupt();
      out = data;
    } else if (method === 8) {
      try {
        // Never inflate more than the entry declared: a lying header fails here instead of exhausting memory.
        out = inflateRawSync(data, { maxOutputLength: Math.max(1, uncompressedSize) });
      } catch (err) {
        if (err instanceof RangeError) throw bomb();
        throw corrupt();
      }
      if (out.length !== uncompressedSize) throw corrupt();
    } else {
      throw corrupt();
    }
    if (keepSet.has(name)) kept.set(name, out);
  }

  return { names, kept };
}
