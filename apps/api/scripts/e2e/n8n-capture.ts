import { createServer, type Server } from "node:http";
import { incidentWebhookPayloadSchema } from "@owentech/shared";
import { verifySignature } from "../../src/incidents/signature";

/**
 * E2E ONLY (M9): an in-process stand-in for the n8n incident workflow, like scripts/n8n-mock.ts but keeping
 * what it accepted so the test can check it. POST /webhook/owentech-incident checks the HMAC signature, the
 * time window and the payload allowlist exactly as n8n does; GET /e2e/deliveries lists what passed.
 * Listens on 127.0.0.1 only. Holds only the allowlisted alert fields (no customer data by design).
 */
export function startN8nCapture(port: number, secret: string): Server {
  const accepted: { at: string; detailCode: string | null; correlationId: string | null; summary: string }[] =
    [];
  let rejected = 0;
  const server = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/e2e/deliveries") return reply(200, { accepted, rejected });
    if (req.method !== "POST" || req.url !== "/webhook/owentech-incident") return reply(404, { ok: false });
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const check = verifySignature(
        secret,
        {
          signature: req.headers["x-owentech-signature"] as string | undefined,
          timestamp: req.headers["x-owentech-timestamp"] as string | undefined,
        },
        raw,
        Math.floor(Date.now() / 1000),
      );
      let parsed;
      try {
        parsed = incidentWebhookPayloadSchema.safeParse(JSON.parse(raw));
      } catch {
        parsed = { success: false as const };
      }
      if (!check.ok || !parsed.success) {
        rejected += 1;
        return reply(check.ok ? 400 : 401, { ok: false });
      }
      const p = parsed.data;
      accepted.push({
        at: new Date().toISOString(),
        detailCode: p.detailCode,
        correlationId: p.correlationId,
        summary: p.summary,
      });
      return reply(200, { ok: true });
    });
  });
  return server.listen(port, "127.0.0.1");
}
