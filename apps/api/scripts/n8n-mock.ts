/**
 * M8: a stand-in for the n8n incident workflow, for local testing without installing n8n.
 *
 *   npm run n8n:mock              # listens on http://localhost:5678/webhook/owentech-incident
 *   npm run n8n:mock -- --fail    # answers 503 to everything (to watch retries and dead-letter)
 *
 * Does what the real workflow does, except sending the email: checks the HMAC signature and the 5-minute time
 * window, validates the payload against the strict allowlist, skips duplicate deliveries, and prints the email
 * subject and safe fields. Never prints the secret. Set N8N_INCIDENT_WEBHOOK_URL to the URL above in .env and
 * restart the worker.
 */
import { createServer } from "node:http";
import { incidentEmailSubject, incidentWebhookPayloadSchema } from "@owentech/shared";
import { verifySignature } from "../src/incidents/signature";

const out = (line: string) => process.stdout.write(`${line}\n`);

const PORT = Number(process.env.N8N_MOCK_PORT ?? 5678);
const PATH = "/webhook/owentech-incident";
const fail = process.argv.includes("--fail");
const secret = process.env.N8N_WEBHOOK_SHARED_SECRET;
if (!secret || secret.length < 32) {
  console.error(
    "Set N8N_WEBHOOK_SHARED_SECRET (at least 32 characters) in your .env first. See .env.example.",
  );
  process.exit(1);
}
const seen = new Set<string>();

createServer((req, res) => {
  const reply = (status: number, body: Record<string, unknown>) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "POST" || req.url !== PATH) return reply(404, { ok: false });
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (c: Buffer) => {
    size += c.length;
    if (size > 64 * 1024) req.destroy();
    else chunks.push(c);
  });
  req.on("end", () => {
    const at = new Date().toISOString();
    if (fail) {
      out(`${at}  503 (--fail): pretending n8n is down`);
      return reply(503, { ok: false });
    }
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
    if (!check.ok) {
      out(`${at}  401 rejected: ${check.reason}`);
      return reply(401, { ok: false });
    }
    let parsed;
    try {
      parsed = incidentWebhookPayloadSchema.safeParse(JSON.parse(raw));
    } catch {
      parsed = { success: false as const };
    }
    if (!parsed.success) {
      out(`${at}  400 payload failed the allowlist check`);
      return reply(400, { ok: false });
    }
    const delivery = String(req.headers["x-owentech-delivery"] ?? "");
    if (seen.has(delivery)) {
      out(`${at}  200 duplicate delivery ${delivery}: no second email`);
      return reply(200, { ok: true, duplicate: true });
    }
    seen.add(delivery);
    const p = parsed.data;
    out(`\n${at}  200 WOULD EMAIL: ${incidentEmailSubject(p)}`);
    out(
      `  ${p.summary}\n  occurrences ${p.occurrenceCount}${p.followUp ? " (follow-up)" : ""} · ` +
        `first ${p.firstSeenAt} · last ${p.lastSeenAt}\n  fingerprint ${p.fingerprint}` +
        `${p.detailCode ? ` · code ${p.detailCode}` : ""}${p.companyId ? ` · company ${p.companyId}` : ""}` +
        `${p.correlationId ? ` · request ${p.correlationId}` : ""}\n  ${p.dashboardUrl}`,
    );
    return reply(200, { ok: true });
  });
}).listen(PORT, "127.0.0.1", () => {
  out(`n8n mock listening on http://localhost:${PORT}${PATH}${fail ? " (answering 503)" : ""}`);
});
