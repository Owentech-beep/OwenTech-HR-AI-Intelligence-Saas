import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { incidentEmailSubject, type IncidentWebhookPayload } from "@owentech/shared";
import { signBody } from "./signature";

/**
 * M8: runs the n8n workflow's own Code node (n8n/workflows/incident-alert.json) against alerts signed exactly as
 * the notifier signs them, so the app and the workflow can't drift apart. n8n itself isn't needed: the "Compute
 * signature" Crypto node is reproduced from its own expression (HMAC-SHA256, hex, with the credential's secret),
 * and the Code node's globals ($input, $getWorkflowStaticData) are provided the way n8n provides them.
 */
const workflow = JSON.parse(
  readFileSync(new URL("../../../../n8n/workflows/incident-alert.json", import.meta.url), "utf8"),
) as { nodes: { name: string; type: string; parameters: Record<string, unknown>; credentials?: unknown }[] };
const code = workflow.nodes.find((n) => n.type === "n8n-nodes-base.code")!.parameters.jsCode as string;
const cryptoNode = workflow.nodes.find((n) => n.type === "n8n-nodes-base.crypto")!;
const valueExpression = (cryptoNode.parameters.value as string)
  .replace(/^=\{\{\s*/, "")
  .replace(/\s*\}\}$/, "");

/** What the Crypto node adds to the item: HMAC of its own `value` expression, or nothing without a secret. */
function cryptoNodeOutput(json: Record<string, unknown>, secret: string | null) {
  if (secret === null) return json;
  const value = new Function("$json", `return (${valueExpression});`)(json) as string;
  const name = cryptoNode.parameters.dataPropertyName as string;
  return { ...json, [name]: createHmac("sha256", secret).update(value).digest("hex") };
}
const SECRET = "n8n-test-secret-0123456789abcdef0123456789";

const payload: IncidentWebhookPayload = {
  version: 1,
  incidentId: "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  shortId: "3f2a9c1b",
  fingerprint: "ai:ai.chat_provider_failed:http_529",
  severity: "error",
  service: "ai",
  eventType: "ai.chat_provider_failed",
  detailCode: "http_529",
  summary: "The AI chat provider (Claude) is failing repeatedly: errors, rate limits or timeouts.",
  companyId: null,
  occurrenceCount: 7,
  firstSeenAt: "2026-12-14T09:50:00.000Z",
  lastSeenAt: "2026-12-14T09:59:00.000Z",
  correlationId: "req-123",
  followUp: false,
  environment: "staging",
  dashboardUrl: "https://app.example.test/platform#incident-3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  sentAt: "2026-12-14T10:00:00.000Z",
};

function runNode(
  headers: Record<string, string>,
  rawBody: string,
  memory: Record<string, unknown>,
  secret: string | null = SECRET,
) {
  const fn = new Function("$input", "$getWorkflowStaticData", code) as (
    ...a: unknown[]
  ) => { json: { action: string; reason: string; subject: string; text: string } }[];
  // n8n lowercases header names and parses the JSON body.
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const json = cryptoNodeOutput({ headers: lower, body: JSON.parse(rawBody) }, secret);
  const input = { first: () => ({ json }) };
  return fn(input, () => memory)[0]!.json;
}

function signed(body = JSON.stringify(payload), ts = Math.floor(Date.now() / 1000), delivery = "delivery-1") {
  return {
    headers: {
      "X-OwenTech-Timestamp": String(ts),
      "X-OwenTech-Signature": signBody(SECRET, ts, body),
      "X-OwenTech-Delivery": delivery,
    },
    body,
  };
}

describe("n8n incident workflow", () => {
  it("accepts an alert signed by the notifier and formats the spec §10.3 email", () => {
    const { headers, body } = signed();
    const out = runNode(headers, body, {});
    expect(out.action).toBe("send");
    expect(out.subject).toBe(incidentEmailSubject(payload));
    expect(out.subject).toBe("[OwenTech HR Intelligence][ERROR][staging] ai incident 3f2a9c1b");
    for (const field of [
      "Incident: 3f2a9c1b",
      "Fingerprint:",
      "Occurrences: 7",
      "First seen:",
      "Request ID: req-123",
    ]) {
      expect(out.text).toContain(field);
    }
    expect(out.text).toContain(payload.dashboardUrl);
  });

  it("sends each delivery once", () => {
    const memory = {};
    const { headers, body } = signed();
    expect(runNode(headers, body, memory).action).toBe("send");
    expect(runNode(headers, body, memory).action).toBe("duplicate");
  });

  it("rejects a wrong secret, a changed body, an old timestamp and missing headers", () => {
    const { headers, body } = signed();
    expect(runNode(headers, body, {}, "another-secret-0123456789abcdef0123456789")).toMatchObject({
      action: "reject",
      reason: "bad_signature",
    });
    expect(runNode(headers, body.replace('"occurrenceCount":7', '"occurrenceCount":8'), {})).toMatchObject({
      action: "reject",
      reason: "bad_signature",
    });
    const old = signed(JSON.stringify(payload), Math.floor(Date.now() / 1000) - 301);
    expect(runNode(old.headers, old.body, {})).toMatchObject({ action: "reject", reason: "stale_timestamp" });
    expect(runNode({}, body, {})).toMatchObject({ action: "reject", reason: "missing_headers" });
    expect(runNode(headers, body, {}, null)).toMatchObject({
      action: "reject",
      reason: "secret_not_configured",
    });
  });

  it("keeps the webhook address the app posts to after an import", () => {
    // n8n gives imported webhooks a new webhookId and, when the path equals the old id, replaces the path too.
    const hook = workflow.nodes.find((n) => n.type === "n8n-nodes-base.webhook")! as {
      parameters: Record<string, unknown>;
      webhookId?: string;
    };
    expect(hook.parameters.path).toBe("owentech-incident");
    expect(hook.parameters.httpMethod).toBe("POST");
    expect(hook.webhookId).not.toBe(hook.parameters.path);
  });

  it("runs on n8n Cloud: no require, no $env, the secret only in a Crypto credential", () => {
    expect(code).not.toMatch(/require\(|\$env/);
    expect(JSON.stringify(workflow)).not.toMatch(/\$env/);
    expect(cryptoNode.parameters).toMatchObject({
      action: "hmac",
      type: "SHA256",
      encoding: "hex",
      dataPropertyName: "expectedSignature",
    });
    const wired = (workflow as unknown as { connections: Record<string, { main: { node: string }[][] }> })
      .connections;
    expect(wired["Incident webhook"]!.main[0]![0]!.node).toBe("Compute signature");
    expect(wired["Compute signature"]!.main[0]![0]!.node).toBe("Verify and format");
  });

  it("ships without credentials, secrets or real email addresses", () => {
    const text = JSON.stringify(workflow);
    expect(workflow.nodes.some((n) => n.credentials)).toBe(false);
    expect(text).not.toMatch(/sk-ant-|re_[A-Za-z0-9]{8}|@gmail\.com|password/i);
    const email = workflow.nodes.find((n) => n.type === "n8n-nodes-base.emailSend")!.parameters;
    expect(email.toEmail).toBe("replace-me@example.com");
    expect(email.fromEmail).toContain("<replace-me@example.com>");
  });
});
