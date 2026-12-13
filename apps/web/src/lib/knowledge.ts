import {
  DEFAULT_KNOWLEDGE_MAX_UPLOAD_BYTES,
  KNOWLEDGE_FILE_TYPES,
  type DocumentStatus,
  type KnowledgeDocument,
  type KnowledgeMimeType,
} from "@owentech/shared";

/**
 * Knowledge-base helpers for the Documents page. Everything here is a convenience for the person uploading:
 * the API and the worker re-check type, size and contents, and decide the storage path.
 */

const MIME_BY_EXTENSION = Object.fromEntries(
  Object.entries(KNOWLEDGE_FILE_TYPES).map(([mime, ext]) => [ext, mime as KnowledgeMimeType]),
) as Record<string, KnowledgeMimeType>;

/** Accept attribute for <input type="file">. */
export const ACCEPTED_FILE_TYPES = [
  ...Object.values(KNOWLEDGE_FILE_TYPES).map((ext) => `.${ext}`),
  ...Object.keys(KNOWLEDGE_FILE_TYPES),
].join(",");

export const MAX_UPLOAD_LABEL = formatBytes(DEFAULT_KNOWLEDGE_MAX_UPLOAD_BYTES);

/**
 * The declared type comes from the extension, not `file.type`: browsers report .docx inconsistently (sometimes
 * empty). The worker checks the real file signature, so a renamed file still fails safely.
 */
export function mimeTypeForFileName(name: string): KnowledgeMimeType | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null; // no extension (or only one, like ".pdf")
  return MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** A plain-language problem with the chosen file, or null if it may be sent. */
export function fileProblem(file: File): string | null {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".docm")) {
    return "Macro-enabled Word files (.docm) aren’t accepted. Save it as a normal .docx and try again.";
  }
  if (!mimeTypeForFileName(file.name)) return "Only PDF and Word (.docx) files are supported.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > DEFAULT_KNOWLEDGE_MAX_UPLOAD_BYTES) {
    return `This file is ${formatBytes(file.size)}. Files can be at most ${MAX_UPLOAD_LABEL}.`;
  }
  if (file.name.trim().length < 5 || file.name.length > 255) {
    return "Rename the file (5–255 characters) and try again.";
  }
  return null;
}

/** Suggested title from a file name: "leave-policy_2026.pdf" → "Leave policy 2026". */
export function titleFromFileName(name: string): string {
  const base = name
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = base.charAt(0).toUpperCase() + base.slice(1);
  return title.slice(0, 200);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

const IN_PROGRESS: ReadonlySet<DocumentStatus> = new Set(["queued", "processing"]);

export function isInProgress(status: DocumentStatus): boolean {
  return IN_PROGRESS.has(status);
}

/** All versions of one document. `latest` is the newest version; `live` the version answering questions. */
export interface DocumentGroup {
  groupId: string;
  latest: KnowledgeDocument;
  live: KnowledgeDocument | null;
  versions: KnowledgeDocument[];
}

/** The API lists every version; the page shows one row per document, newest activity first. */
export function groupDocuments(documents: readonly KnowledgeDocument[]): DocumentGroup[] {
  const byGroup = new Map<string, KnowledgeDocument[]>();
  for (const doc of documents) {
    const list = byGroup.get(doc.groupId);
    if (list) list.push(doc);
    else byGroup.set(doc.groupId, [doc]);
  }
  const groups: DocumentGroup[] = [];
  for (const [groupId, versions] of byGroup) {
    versions.sort((a, b) => b.version - a.version);
    const latest = versions[0]!;
    groups.push({
      groupId,
      latest,
      live: versions.find((v) => v.status === "active") ?? null,
      versions,
    });
  }
  const lastActivity = (g: DocumentGroup) => Math.max(...g.versions.map((v) => Date.parse(v.updatedAt) || 0));
  return groups.sort((a, b) => lastActivity(b) - lastActivity(a));
}

export interface KnowledgeSummary {
  live: number;
  inProgress: number;
  needsAttention: number;
  sections: number;
}

/** Counts for the summary cards (archived documents excluded). */
export function summarise(groups: readonly DocumentGroup[]): KnowledgeSummary {
  const open = groups.filter((g) => g.latest.status !== "archived");
  return {
    live: open.filter((g) => g.live).length,
    inProgress: open.filter((g) => isInProgress(g.latest.status)).length,
    needsAttention: open.filter((g) => g.latest.status === "failed").length,
    sections: open.reduce((sum, g) => sum + (g.live?.chunkCount ?? 0), 0),
  };
}
