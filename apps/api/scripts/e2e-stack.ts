/**
 * E2E ONLY (M9 plan §5): the real API and the real worker in one process, for Playwright (`npm run test:e2e`).
 * Never shipped (tsup bundles only src/server.ts and src/worker.ts). Runs only when every Supabase and database
 * URL belongs to the dev project named in E2E_SUPABASE_PROJECT_REF (scripts/e2e/dev-project-guard.ts).
 *
 * Same code as src/server.ts and src/worker.ts, on the dev database and dev Supabase Auth/Storage, with three
 * swaps so the journeys are free, fast and send no email:
 *   - Claude → EchoChatProvider (answers by quoting the cited passage; see scripts/e2e/echo-chat-provider.ts);
 *   - Voyage → the deterministic FakeEmbedder, under its own model name `e2e-fake-embed` (priced at 0 by the
 *     E2E setup), so anything embedded by another worker is caught;
 *   - invitation email → the same Supabase one-time link, written to E2E_OUTBOX_DIR instead of emailed.
 *   - incident alerts → an in-process n8n stand-in (scripts/e2e/n8n-capture.ts) with a per-run secret, so the
 *     alert journey can check a correctly signed, allowlisted payload arrived. Note: like any notifier, it
 *     delivers every due DEV alert, so alerts waiting in the dev outbox are marked sent to this stand-in.
 * No retention loop: that stays with the normal worker.
 *
 *   E2E_API_PORT (default 3100) · E2E_APP_URL (default http://localhost:5174) · E2E_OUTBOX_DIR (required)
 *   E2E_N8N_PORT (default 5679) · E2E_N8N_SECRET (required, made fresh by Playwright for each run)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { loadEnv, requireServerSecrets } from "../src/config/env";
import { createLogger } from "../src/lib/logger";
import { createApp } from "../src/app";
import { createDatabase } from "../src/db/client";
import { PgDataStore } from "../src/tenancy/pg-store";
import { createSupabaseJwtVerifier } from "../src/auth/jwt";
import { invitationRedirectUrl, InviteDeliveryError, type InviteMailer } from "../src/auth/invite-mailer";
import { createTenancyService } from "../src/tenancy/service";
import { PgKnowledgeStore, PgWorkerStore } from "../src/knowledge/pg-store";
import { createSupabaseDocumentStorage } from "../src/knowledge/storage";
import { createKnowledgeService } from "../src/knowledge/service";
import { PgPlansStore } from "../src/plans/plans";
import { createAssistantService } from "../src/assistant/service";
import { PgAssistantStore, missingPriceRows } from "../src/assistant/pg-store";
import { createRequestService } from "../src/requests/service";
import { PgRequestStore } from "../src/requests/pg-store";
import { createUsageService } from "../src/usage/service";
import { PgUsageStore } from "../src/usage/pg-store";
import { createIncidentRecorder } from "../src/incidents/recorder";
import { PgIncidentWriteStore, PgPlatformIncidentStore } from "../src/incidents/pg-store";
import { createIncidentService } from "../src/incidents/service";
import { createWorker } from "../src/worker/runner";
import { PgOutboxStore } from "../src/incidents/pg-store";
import { createNotifier } from "../src/incidents/notifier";
import { startN8nCapture } from "./e2e/n8n-capture";
import { unconfiguredEmailSender } from "../src/notifications/email";
import { FakeEmbedder } from "../test/support/fake-embedder";
import { EchoChatProvider } from "./e2e/echo-chat-provider";
import { assertDevProject } from "./e2e/dev-project-guard";

export const E2E_EMBEDDING_MODEL = "e2e-fake-embed";

// Fail closed: every Supabase and database URL must belong to the dev project named in E2E_SUPABASE_PROJECT_REF
// (security review M2). Checked before anything connects.
try {
  assertDevProject();
} catch (err) {
  console.error(`e2e-stack: ${(err as Error).message}`);
  process.exit(1);
}
const base = loadEnv();
const outboxDir = process.env.E2E_OUTBOX_DIR;
const n8nSecret = process.env.E2E_N8N_SECRET;
if (!outboxDir || !n8nSecret || n8nSecret.length < 32) {
  console.error("e2e-stack: E2E_OUTBOX_DIR and E2E_N8N_SECRET must be set (Playwright's config sets them).");
  process.exit(1);
}
const n8nPort = Number(process.env.E2E_N8N_PORT ?? 5679);
mkdirSync(outboxDir, { recursive: true });

const port = Number(process.env.E2E_API_PORT ?? 3100);
const appUrl = process.env.E2E_APP_URL ?? "http://localhost:5174";
const env = requireServerSecrets({ ...base, PORT: port, APP_URL: appUrl });
const logger = createLogger(process.env.E2E_LOG_LEVEL ?? "warn", "e2e");
const database = createDatabase(env.DATABASE_URL);

/** Generates the same one-time link Supabase would email, and saves it for the test instead. */
function outboxInviteMailer(): InviteMailer {
  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  return {
    async sendInvite({ email, invitationId }) {
      const redirectTo = invitationRedirectUrl(appUrl, invitationId);
      let res = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
      let type: "invite" | "magiclink" = "invite";
      if (res.error) {
        res = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo } });
        type = "magiclink";
      }
      const tokenHash = res.data?.properties?.hashed_token;
      if (res.error || !tokenHash) throw new InviteDeliveryError();
      const file = join(outboxDir!, `invite-${email.toLowerCase()}.json`);
      writeFileSync(file, JSON.stringify({ email, invitationId, tokenHash, type }));
      return type === "invite" ? "sent" : "existing_user";
    },
  };
}

const store = new PgDataStore(database);
const tenancyService = createTenancyService({
  store,
  logger,
  mailer: outboxInviteMailer(),
  config: {
    inviteTtlHours: env.INVITE_TTL_HOURS,
    inviteResendCooldownMinutes: env.INVITE_RESEND_COOLDOWN_MINUTES,
  },
});
const incidents = createIncidentRecorder({ store: new PgIncidentWriteStore(database, "api"), logger });
const usage = createUsageService({ store: new PgUsageStore(database), logger });
const storage = createSupabaseDocumentStorage({
  supabaseUrl: env.SUPABASE_URL,
  serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  bucket: env.SUPABASE_STORAGE_BUCKET,
});
const embedder = new FakeEmbedder(E2E_EMBEDDING_MODEL);
const knowledge = createKnowledgeService({
  store: new PgKnowledgeStore(database),
  storage,
  logger,
  usage: usage.gate,
  incidents,
  config: {
    maxUploadBytes: env.KNOWLEDGE_MAX_UPLOAD_MB * 1024 * 1024,
    minSimilarity: 0.3,
  },
  embedder,
});
const assistant = createAssistantService({
  store: new PgAssistantStore(database),
  knowledge,
  usage: usage.gate,
  incidents,
  logger,
  config: {
    fastModel: env.ANTHROPIC_MODEL_FAST,
    qualityModel: env.ANTHROPIC_MODEL_QUALITY,
    effortFast: env.AI_EFFORT_FAST,
    effortQuality: env.AI_EFFORT_QUALITY,
    maxTokensFast: env.AI_MAX_TOKENS_FAST,
    maxTokensQuality: env.AI_MAX_TOKENS_QUALITY,
    routing: {
      weakSimilarity: env.AI_ROUTE_WEAK_SIMILARITY,
      longQuestionChars: env.AI_ROUTE_LONG_QUESTION_CHARS,
    },
    maxPassages: 6,
  },
  provider: new EchoChatProvider(),
});

const missing = await missingPriceRows(database, [
  { provider: "anthropic", modelId: env.ANTHROPIC_MODEL_FAST },
  { provider: "anthropic", modelId: env.ANTHROPIC_MODEL_QUALITY },
  { provider: "voyage", modelId: E2E_EMBEDDING_MODEL },
]);
// Playwright starts this before the E2E setup, which adds the fake model's price row. Until then the assistant
// itself refuses unpriced models, so nothing runs unmetered.
if (missing.length > 0)
  logger.warn({ models: missing }, "no price row yet (the E2E setup adds the fake one)");

const app = createApp({
  env,
  logger,
  incidents,
  incidentService: createIncidentService({ store: new PgPlatformIncidentStore(database) }),
  readinessChecks: { database: () => database.ping() },
  tenancy: {
    verifier: createSupabaseJwtVerifier({ supabaseUrl: env.SUPABASE_URL }),
    store,
    service: tenancyService,
    logger,
  },
  knowledge,
  assistant,
  requests: createRequestService({ store: new PgRequestStore(database), logger }),
  usage,
  plans: new PgPlansStore(database),
});

const worker = createWorker({
  store: new PgWorkerStore(database),
  storage,
  embedder,
  email: { sender: unconfiguredEmailSender, appUrl },
  incidents: createIncidentRecorder({ store: new PgIncidentWriteStore(database, "worker"), logger }),
  logger,
  workerId: "e2e-worker",
  config: {
    pollIntervalMs: 500,
    leaseSeconds: env.WORKER_LEASE_SECONDS,
    ingestTimeoutMs: env.INGEST_TIMEOUT_MS,
    limits: {
      maxBytes: env.KNOWLEDGE_MAX_UPLOAD_MB * 1024 * 1024,
      maxPages: env.KNOWLEDGE_MAX_PAGES,
      maxChunks: 2000,
    },
  },
});

const n8n = startN8nCapture(n8nPort, n8nSecret);
const notifier = createNotifier({
  store: new PgOutboxStore(database),
  config: {
    webhookUrl: `http://127.0.0.1:${n8nPort}/webhook/owentech-incident`,
    secret: n8nSecret,
    timeoutMs: 5000,
    pollIntervalMs: 1000,
  },
  environment: env.NODE_ENV,
  appUrl,
  logger,
  workerId: "e2e-worker:notifier",
});

const server = app.listen(port, () => {
  worker.start();
  notifier.start();
  process.stdout.write(`e2e-stack: API on http://localhost:${port} (app ${appUrl}), worker started\n`);
});

async function shutdown() {
  server.close();
  n8n.close();
  await Promise.all([worker.stop(), notifier.stop()]);
  await database.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
