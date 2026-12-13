import type { KnowledgeDocument } from "@owentech/shared";

/** Synthetic knowledge documents for tests only. */
let counter = 0;

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

export function doc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  counter += 1;
  const id = overrides.id ?? uuid(counter);
  return {
    id,
    groupId: id,
    title: "Leave policy",
    category: "leave_policy",
    version: 1,
    status: "active",
    mimeType: "application/pdf",
    originalFileName: "leave-policy.pdf",
    fileSizeBytes: 250_000,
    pageCount: 12,
    chunkCount: 18,
    failureReason: null,
    effectiveFrom: null,
    effectiveTo: null,
    uploadedBy: null,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
    ...overrides,
  };
}

export function testFile(name: string, sizeBytes = 2048, type = ""): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: sizeBytes });
  return file;
}

export const SIGNED_UPLOAD = {
  bucket: "hr-knowledge-private",
  path: "company/doc/v1/abc.pdf",
  token: "signed-token",
  signedUrl: "https://storage.example.test/upload?token=signed-token",
  maxBytes: 10 * 1024 * 1024,
};
