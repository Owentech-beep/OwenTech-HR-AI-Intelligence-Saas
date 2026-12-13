import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

/**
 * M3 cross-tenant attack suite (plan §4 "Roles and isolation", threat model T1/T3). A company admin of
 * Company A tries to reach Company B's knowledge documents (and through them B's chunks, jobs and storage
 * objects) via path ids, query, body and header. Every attempt is denied, B's document looks exactly like a
 * non-existent one, nothing of B's is echoed back, and B's data is unchanged.
 *
 * Runs against the in-memory stores (npm test) and the dev database with RLS (npm run test:integration).
 */
export interface M3IsolationEnv {
  app: Express;
  aAdmin: string;
  coA: { id: string };
  coB: { id: string };
  /** An ACTIVE document of Company B (with chunks). */
  bDocumentId: string;
  bDocumentTitle: string;
  inspectB(): Promise<{ title: string; status: string; chunkCount: number; documentCount: number }>;
  teardown(): Promise<void>;
}

const DOCS = "/api/v1/knowledge/documents";

export function defineM3IsolationSuite(label: string, setup: () => Promise<M3IsolationEnv>) {
  describe(`tenant isolation (M3 knowledge) — ${label}`, () => {
    let env: M3IsolationEnv;
    let before: Awaited<ReturnType<M3IsolationEnv["inspectB"]>>;

    beforeAll(async () => {
      env = await setup();
      before = await env.inspectB();
      expect(before.status).toBe("active");
      expect(before.chunkCount).toBeGreaterThan(0);
    });
    afterAll(async () => {
      await env?.teardown();
    });

    const leaksB = (res: request.Response) => {
      const text = JSON.stringify(res.body ?? "");
      return text.includes(env.bDocumentId) || text.includes(env.coB.id) || text.includes(env.bDocumentTitle);
    };
    const denied = (res: request.Response, status: number, code: string) => {
      expect(res.status).toBe(status);
      expect(res.body?.error?.code).toBe(code);
      expect(leaksB(res)).toBe(false);
    };
    const pdf = "application/pdf";

    it("A's list never contains B's documents (also with includeArchived)", async () => {
      for (const path of [DOCS, `${DOCS}?includeArchived=true`]) {
        const res = await request(env.app).get(path).set("Authorization", env.aAdmin);
        expect(res.status).toBe(200);
        expect(leaksB(res)).toBe(false);
      }
    });

    it("B's document id in the path → 404 for read, edit, ingest, new version and archive", async () => {
      const id = env.bDocumentId;
      const a = env.aAdmin;
      denied(await request(env.app).get(`${DOCS}/${id}`).set("Authorization", a), 404, "RESOURCE_NOT_FOUND");
      denied(
        await request(env.app).patch(`${DOCS}/${id}`).set("Authorization", a).send({ title: "Pwned policy" }),
        404,
        "RESOURCE_NOT_FOUND",
      );
      denied(
        await request(env.app).post(`${DOCS}/${id}/ingest`).set("Authorization", a),
        404,
        "RESOURCE_NOT_FOUND",
      );
      denied(
        await request(env.app)
          .post(`${DOCS}/${id}/versions`)
          .set("Authorization", a)
          .send({ fileName: "evil.pdf", mimeType: pdf, sizeBytes: 100 }),
        404,
        "RESOURCE_NOT_FOUND",
      );
      denied(
        await request(env.app).delete(`${DOCS}/${id}`).set("Authorization", a),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    it("naming Company B in header, query or body → 403 TENANT_MISMATCH", async () => {
      const a = env.aAdmin;
      const b = env.coB.id;
      denied(
        await request(env.app).get(DOCS).set("Authorization", a).set("x-company-id", b),
        403,
        "TENANT_MISMATCH",
      );
      denied(
        await request(env.app).get(`${DOCS}?company_id=${b}`).set("Authorization", a),
        403,
        "TENANT_MISMATCH",
      );
      denied(
        await request(env.app)
          .get(`${DOCS}/${env.bDocumentId}`)
          .set("Authorization", a)
          .set("x-company-id", b),
        403,
        "TENANT_MISMATCH",
      );
      denied(
        await request(env.app).post(DOCS).set("Authorization", a).send({
          companyId: b,
          title: "Planted",
          category: "other",
          fileName: "p.pdf",
          mimeType: pdf,
          sizeBytes: 10,
        }),
        403,
        "TENANT_MISMATCH",
      );
      denied(
        await request(env.app)
          .delete(`${DOCS}/${env.bDocumentId}`)
          .set("Authorization", a)
          .set("x-company-id", b),
        403,
        "TENANT_MISMATCH",
      );
    });

    it("A cannot plant a document or storage path inside Company B", async () => {
      const res = await request(env.app)
        .post(DOCS)
        .set("Authorization", env.aAdmin)
        .send({
          title: "Planted",
          category: "other",
          fileName: "p.pdf",
          mimeType: pdf,
          sizeBytes: 10,
          storagePath: `${env.coB.id}/x/v1/${"0".repeat(32)}.pdf`,
        });
      denied(res, 400, "VALIDATION_FAILED");
      const ok = await request(env.app)
        .post(DOCS)
        .set("Authorization", env.aAdmin)
        .send({ title: "Own doc", category: "other", fileName: "own.pdf", mimeType: pdf, sizeBytes: 10 });
      expect(ok.status).toBe(201);
      expect(ok.body.upload.path.startsWith(`${env.coA.id}/`)).toBe(true);
    });

    it("B's document, chunks and document count are unchanged", async () => {
      expect(await env.inspectB()).toEqual(before);
    });
  });
}
