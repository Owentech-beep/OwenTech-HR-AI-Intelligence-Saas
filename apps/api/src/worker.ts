import { alertConfigProblem, alertsConfigured, loadEnv, requireServerSecrets } from "./config/env";
import { createLogger } from "./lib/logger";
import { createDatabase, loginRoleVerdict } from "./db/client";
import { PgWorkerStore } from "./knowledge/pg-store";
import { createSupabaseDocumentStorage } from "./knowledge/storage";
import { createWorker } from "./worker/runner";
import { createVoyageEmbeddingProvider } from "./ai/voyage";
import { createResendEmailSender, unconfiguredEmailSender } from "./notifications/email";
import { createIncidentRecorder } from "./incidents/recorder";
import { PgIncidentWriteStore, PgOutboxStore } from "./incidents/pg-store";
import { createNotifier, type Notifier } from "./incidents/notifier";
import { createRetentionJob } from "./retention/retention";
import { PgRetentionStore } from "./retention/pg-store";

/**
 * Worker process entry point (ADR-007): `npm run dev:worker` / `npm run start:worker`.
 * Uses the same restricted DATABASE_URL login as the API and switches to the RLS-bound app_worker role.
 */
const env = requireServerSecrets(loadEnv());
const logger = createLogger(env.LOG_LEVEL, "worker");

// M4 (Owen, 2026-12-13): documents only become active WITH embeddings, so without a key the worker would just
// fail every document. Refuse to start instead, with the variable's name (never its value).
if (!env.VOYAGE_API_KEY) {
  logger.fatal("refusing to start: VOYAGE_API_KEY is not set (add it to your .env; see .env.example)");
  process.exit(1);
}
// M8: staging/production must be able to deliver incident alerts (names only, never values).
const alertProblem = alertConfigProblem(env);
if (alertProblem && (env.NODE_ENV === "staging" || env.NODE_ENV === "production")) {
  logger.fatal(`refusing to start: ${alertProblem} (see .env.example and n8n/README.md)`);
  process.exit(1);
}
const database = createDatabase(env.DATABASE_URL);

const strictEnv = env.NODE_ENV === "production" || env.NODE_ENV === "staging";
try {
  const role = await database.inspectLoginRole();
  const verdict = loginRoleVerdict(role, env.NODE_ENV);
  if (verdict.level === "refuse") {
    logger.fatal({ dbRole: role.name }, `refusing to start: ${verdict.reason}`);
    process.exit(1);
  }
  if (verdict.level === "warn") logger.warn({ dbRole: role.name }, verdict.reason);
} catch (err) {
  logger.error({ err }, "could not check the database login role");
  if (strictEnv) process.exit(1);
}

const worker = createWorker({
  store: new PgWorkerStore(database),
  storage: createSupabaseDocumentStorage({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: env.SUPABASE_STORAGE_BUCKET,
  }),
  embedder: createVoyageEmbeddingProvider({
    apiKey: env.VOYAGE_API_KEY,
    model: env.VOYAGE_EMBEDDING_MODEL,
    timeoutMs: env.VOYAGE_TIMEOUT_MS,
  }),
  // M6: HR request emails. Without a Resend key and sender address, notify jobs are skipped (cancelled).
  email: {
    sender:
      env.EMAIL_PROVIDER_API_KEY && env.EMAIL_FROM
        ? createResendEmailSender({
            apiKey: env.EMAIL_PROVIDER_API_KEY,
            from: env.EMAIL_FROM,
            timeoutMs: env.EMAIL_TIMEOUT_MS,
          })
        : unconfiguredEmailSender,
    appUrl: env.APP_URL,
  },
  incidents: createIncidentRecorder({ store: new PgIncidentWriteStore(database, "worker"), logger }),
  logger,
  config: {
    pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    leaseSeconds: env.WORKER_LEASE_SECONDS,
    ingestTimeoutMs: env.INGEST_TIMEOUT_MS,
    limits: {
      maxBytes: env.KNOWLEDGE_MAX_UPLOAD_MB * 1024 * 1024,
      maxPages: env.KNOWLEDGE_MAX_PAGES,
      maxChunks: 2000,
    },
  },
});

worker.start();
logger.info({ workerId: worker.workerId }, "worker started");

// M8 notifier: a second loop that delivers incident alerts to n8n. Without its settings (development only),
// alerts wait in the outbox and are sent once the settings are added.
let notifier: Notifier | null = null;
if (alertsConfigured(env)) {
  notifier = createNotifier({
    store: new PgOutboxStore(database),
    config: {
      webhookUrl: env.N8N_INCIDENT_WEBHOOK_URL!,
      secret: env.N8N_WEBHOOK_SHARED_SECRET!,
      timeoutMs: env.NOTIFIER_TIMEOUT_MS,
      pollIntervalMs: env.NOTIFIER_POLL_INTERVAL_MS,
    },
    environment: env.NODE_ENV,
    appUrl: env.APP_URL,
    logger,
    workerId: `${worker.workerId}:notifier`,
  });
  notifier.start();
  logger.info("incident notifier started");
} else {
  logger.warn(
    `incident alerts are not sent: ${alertProblem ?? "settings missing"}. They wait in the outbox.`,
  );
}
// M9 retention: once shortly after start, then daily. Conversations linked to an HR request are kept.
const retention = createRetentionJob({
  store: new PgRetentionStore(database),
  config: { retentionMonths: env.CONVERSATION_RETENTION_MONTHS },
  logger,
});
retention.start();
logger.info({ retentionMonths: env.CONVERSATION_RETENTION_MONTHS }, "conversation retention scheduled");

if (!env.EMAIL_PROVIDER_API_KEY || !env.EMAIL_FROM) {
  logger.warn("EMAIL_PROVIDER_API_KEY or EMAIL_FROM is not set: HR request emails are skipped");
}

async function shutdown(signal: string) {
  logger.info({ signal }, "worker shutting down");
  setTimeout(() => process.exit(1), 30_000).unref();
  await Promise.all([worker.stop(), notifier?.stop(), retention.stop()]);
  await database.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
