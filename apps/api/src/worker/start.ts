import type { Logger } from "pino";
import { alertConfigProblem, alertsConfigured, type ServerEnv } from "../config/env";
import { createDatabase, loginRoleVerdict } from "../db/client";
import { PgWorkerStore } from "../knowledge/pg-store";
import { createSupabaseDocumentStorage } from "../knowledge/storage";
import { createWorker } from "./runner";
import { createVoyageEmbeddingProvider } from "../ai/voyage";
import { createResendEmailSender, unconfiguredEmailSender } from "../notifications/email";
import { createIncidentRecorder } from "../incidents/recorder";
import { PgIncidentWriteStore, PgOutboxStore } from "../incidents/pg-store";
import { createNotifier, type Notifier } from "../incidents/notifier";
import { createRetentionJob } from "../retention/retention";
import { PgRecordsRetentionStore, PgRetentionStore } from "../retention/pg-store";
import { createRecordsRetentionJob } from "../retention/records";

/** A start-up check failed: the caller logs the message (names only, never values) and exits. */
export class BackgroundWorkRefused extends Error {}

export interface BackgroundWork {
  workerId: string;
  /** Stops the job loop, the notifier and the retention job, then closes their database pool. */
  stop(): Promise<void>;
}

/**
 * The background work (ADR-007): document jobs and emails, the M8 incident notifier, and the retention jobs
 * (M9 conversations, M10 HR requests and audit events). Runs in the worker process (`worker.ts`), or, on
 * staging's free Render plan only, inside the API process when RUN_WORKER_IN_API is set (M10, Owen 2026-12-17). Either way it has its own database pool on the
 * restricted DATABASE_URL login and switches to the RLS-bound app_worker role, as before.
 */
export async function startBackgroundWork(env: ServerEnv, logger: Logger): Promise<BackgroundWork> {
  // M4 (Owen, 2026-12-13): documents only become active WITH embeddings, so without a key the worker would just
  // fail every document. Refuse to start instead, with the variable's name (never its value).
  if (!env.VOYAGE_API_KEY) {
    throw new BackgroundWorkRefused("VOYAGE_API_KEY is not set (add it to your .env; see .env.example)");
  }
  const strictEnv = env.NODE_ENV === "production" || env.NODE_ENV === "staging";
  // M8: staging/production must be able to deliver incident alerts (names only, never values).
  const alertProblem = alertConfigProblem(env);
  if (alertProblem && strictEnv) {
    throw new BackgroundWorkRefused(`${alertProblem} (see .env.example and n8n/README.md)`);
  }
  const database = createDatabase(env.DATABASE_URL);

  try {
    const role = await database.inspectLoginRole();
    const verdict = loginRoleVerdict(role, env.NODE_ENV);
    if (verdict.level === "refuse") {
      await database.close();
      throw new BackgroundWorkRefused(verdict.reason);
    }
    if (verdict.level === "warn") logger.warn({ dbRole: role.name }, verdict.reason);
  } catch (err) {
    if (err instanceof BackgroundWorkRefused) throw err;
    logger.error({ err }, "could not check the database login role");
    if (strictEnv) {
      await database.close();
      throw new BackgroundWorkRefused("could not check the database login role");
    }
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
  // M10 records retention: closed HR requests (with comments) and audit events, never under 36 months.
  const records = createRecordsRetentionJob({
    store: new PgRecordsRetentionStore(database),
    config: { requestMonths: env.HR_REQUEST_RETENTION_MONTHS, auditMonths: env.AUDIT_RETENTION_MONTHS },
    logger,
  });
  records.start();
  logger.info(
    { requestMonths: env.HR_REQUEST_RETENTION_MONTHS, auditMonths: env.AUDIT_RETENTION_MONTHS },
    "records retention scheduled",
  );

  if (!env.EMAIL_PROVIDER_API_KEY || !env.EMAIL_FROM) {
    logger.warn("EMAIL_PROVIDER_API_KEY or EMAIL_FROM is not set: HR request emails are skipped");
  }

  return {
    workerId: worker.workerId,
    async stop() {
      await Promise.all([worker.stop(), notifier?.stop(), retention.stop(), records.stop()]);
      await database.close();
    },
  };
}
