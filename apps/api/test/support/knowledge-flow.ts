import request from "supertest";
import type { Express } from "express";
import { documentUploadResponseSchema } from "@owentech/shared";
import { createLogger } from "../../src/lib/logger";
import { createWorker } from "../../src/worker/runner";
import type { WorkerStore } from "../../src/knowledge/types";
import type { FakeDocumentStorage } from "./fake-knowledge";
import { makePdf, policySentences } from "./document-fixtures";
import { FakeEmbedder } from "./fake-embedder";
import type { EmbeddingProvider } from "../../src/ai/embeddings";

/** A worker over the given store with test-friendly settings. */
export function testWorker(
  store: WorkerStore,
  storage: FakeDocumentStorage,
  workerId = "it-worker",
  embedder: EmbeddingProvider = new FakeEmbedder(),
) {
  return createWorker({
    store,
    storage,
    embedder,
    logger: createLogger(process.env.TEST_LOG_LEVEL ?? "silent", "worker-test"),
    workerId,
    config: {
      pollIntervalMs: 1000,
      leaseSeconds: 300,
      ingestTimeoutMs: 60_000,
      limits: { maxBytes: 10 * 1024 * 1024, maxPages: 300, maxChunks: 2000 },
    },
  });
}

/** Create → upload (synthetic PDF) → ingest through the API, as the browser does. Returns the document id. */
export async function uploadSyntheticPolicy(
  app: Express,
  bearer: string,
  storage: FakeDocumentStorage,
  title: string,
): Promise<string> {
  const created = await request(app).post("/api/v1/knowledge/documents").set("Authorization", bearer).send({
    title,
    category: "leave_policy",
    fileName: "policy.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4096,
  });
  if (created.status !== 201)
    throw new Error(`create failed: ${created.status} ${JSON.stringify(created.body)}`);
  const { document, upload } = documentUploadResponseSchema.parse(created.body);
  storage.put(
    upload.path,
    await makePdf([[{ text: "Leave Policy", size: 18 }, policySentences(3, "annual leave")]]),
  );
  const ingest = await request(app)
    .post(`/api/v1/knowledge/documents/${document.id}/ingest`)
    .set("Authorization", bearer);
  if (ingest.status !== 202)
    throw new Error(`ingest failed: ${ingest.status} ${JSON.stringify(ingest.body)}`);
  return document.id;
}
