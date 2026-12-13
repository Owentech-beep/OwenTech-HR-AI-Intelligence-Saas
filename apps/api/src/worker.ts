import { loadEnv, requireServerSecrets } from "./config/env";
import { createLogger } from "./lib/logger";
import { createDatabase, loginRoleVerdict } from "./db/client";
import { PgWorkerStore } from "./knowledge/pg-store";
import { createSupabaseDocumentStorage } from "./knowledge/storage";
import { createWorker } from "./worker/runner";

/**
 * Worker process entry point (ADR-007): `npm run dev:worker` / `npm run start:worker`.
 * Uses the same restricted DATABASE_URL login as the API and switches to the RLS-bound app_worker role.
 */
const env = requireServerSecrets(loadEnv());
const logger = createLogger(env.LOG_LEVEL, "worker");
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

async function shutdown(signal: string) {
  logger.info({ signal }, "worker shutting down");
  setTimeout(() => process.exit(1), 30_000).unref();
  await worker.stop();
  await database.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
