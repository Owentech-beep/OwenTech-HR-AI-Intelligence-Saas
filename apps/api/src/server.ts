import { alertsConfigured, loadEnv, requireServerSecrets } from "./config/env";
import { createLogger } from "./lib/logger";
import { createApp } from "./app";
import { createDatabase, loginRoleVerdict } from "./db/client";
import { PgDataStore } from "./tenancy/pg-store";
import { createSupabaseJwtVerifier } from "./auth/jwt";
import { createSupabaseInviteMailer } from "./auth/invite-mailer";
import { createTenancyService } from "./tenancy/service";
import { PgKnowledgeStore } from "./knowledge/pg-store";
import { createSupabaseDocumentStorage } from "./knowledge/storage";
import { createKnowledgeService } from "./knowledge/service";
import { createVoyageEmbeddingProvider } from "./ai/voyage";
import { PgPlansStore } from "./plans/plans";
import { createAssistantService } from "./assistant/service";
import { PgAssistantStore, missingPriceRows } from "./assistant/pg-store";
import { createAnthropicChatProvider } from "./ai/anthropic";
import { createRequestService } from "./requests/service";
import { PgRequestStore } from "./requests/pg-store";
import { createUsageService } from "./usage/service";
import { PgUsageStore } from "./usage/pg-store";
import { createIncidentRecorder } from "./incidents/recorder";
import { PgIncidentWriteStore, PgPlatformIncidentStore } from "./incidents/pg-store";
import { createIncidentService } from "./incidents/service";
import { BackgroundWorkRefused, startBackgroundWork, type BackgroundWork } from "./worker/start";

const env = requireServerSecrets(loadEnv());
const logger = createLogger(env.LOG_LEVEL);

const database = createDatabase(env.DATABASE_URL);
const store = new PgDataStore(database);
const service = createTenancyService({
  store,
  logger,
  mailer: createSupabaseInviteMailer({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    appUrl: env.APP_URL,
  }),
  config: {
    inviteTtlHours: env.INVITE_TTL_HOURS,
    inviteResendCooldownMinutes: env.INVITE_RESEND_COOLDOWN_MINUTES,
  },
});

// M7: plan features, monthly AI allowance and seat checks; the assistant and the test search ask it first.
// M8: incidents are recorded by the API as app_api; the worker's notifier delivers the alerts.
const incidents = createIncidentRecorder({ store: new PgIncidentWriteStore(database, "api"), logger });
const usage = createUsageService({
  store: new PgUsageStore(database),
  logger,
  alertsConfigured: alertsConfigured(env),
});

const knowledge = createKnowledgeService({
  store: new PgKnowledgeStore(database),
  storage: createSupabaseDocumentStorage({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: env.SUPABASE_STORAGE_BUCKET,
  }),
  logger,
  usage: usage.gate,
  incidents,
  config: {
    maxUploadBytes: env.KNOWLEDGE_MAX_UPLOAD_MB * 1024 * 1024,
    minSimilarity: env.KNOWLEDGE_MIN_SIMILARITY,
  },
  // Without a key the API still runs (sign-in, uploads…); only search answers 503.
  ...(env.VOYAGE_API_KEY
    ? {
        embedder: createVoyageEmbeddingProvider({
          apiKey: env.VOYAGE_API_KEY,
          model: env.VOYAGE_EMBEDDING_MODEL,
          timeoutMs: env.VOYAGE_TIMEOUT_MS,
        }),
      }
    : {}),
});
if (!env.VOYAGE_API_KEY) logger.warn("VOYAGE_API_KEY is not set: knowledge search is unavailable");

// M5: without ANTHROPIC_API_KEY the API still runs; the assistant reports itself unavailable (503).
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
  ...(env.ANTHROPIC_API_KEY
    ? {
        provider: createAnthropicChatProvider({
          apiKey: env.ANTHROPIC_API_KEY,
          timeoutMs: env.AI_TIMEOUT_MS,
          maxRetries: env.AI_MAX_RETRIES,
          refusalFallback: env.AI_REFUSAL_FALLBACK === "default",
        }),
      }
    : {}),
});
if (!env.ANTHROPIC_API_KEY) logger.warn("ANTHROPIC_API_KEY is not set: the HR assistant is unavailable");

// M6: HR requests. Emails are queued as jobs and sent by the worker.
const requests = createRequestService({ store: new PgRequestStore(database), logger });

const app = createApp({
  env,
  logger,
  incidents,
  incidentService: createIncidentService({ store: new PgPlatformIncidentStore(database) }),
  readinessChecks: { database: () => database.ping() },
  tenancy: {
    verifier: createSupabaseJwtVerifier({ supabaseUrl: env.SUPABASE_URL }),
    store,
    service,
    logger,
  },
  knowledge,
  assistant,
  requests,
  usage,
  plans: new PgPlansStore(database),
});

// Security review M2: never serve staging/production traffic through a login role that bypasses RLS.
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
  // Can't verify (e.g. database unreachable): fail closed where it matters, carry on in development.
  logger.error({ err }, "could not check the database login role");
  if (strictEnv) process.exit(1);
}

// Plan §5: never run a configured model without a price row, so no AI call can go unmetered.
try {
  const missing = await missingPriceRows(database, [
    { provider: "anthropic", modelId: env.ANTHROPIC_MODEL_FAST },
    { provider: "anthropic", modelId: env.ANTHROPIC_MODEL_QUALITY },
    ...(env.VOYAGE_API_KEY ? [{ provider: "voyage" as const, modelId: env.VOYAGE_EMBEDDING_MODEL }] : []),
  ]);
  if (missing.length > 0) {
    logger.fatal({ models: missing }, "refusing to start: no active ai_model_prices row for these models");
    process.exit(1);
  }
} catch (err) {
  logger.error({ err }, "could not check the AI price list");
  if (strictEnv) process.exit(1);
}

// M10: staging on Render's free plan has no separate worker service, so the API runs the background work too,
// with its own database pool and "worker" log label. Refusals stop the API as well: staging without the
// worker would accept uploads it never processes.
let background: BackgroundWork | null = null;
if (env.RUN_WORKER_IN_API) {
  const workerLogger = createLogger(env.LOG_LEVEL, "worker");
  try {
    background = await startBackgroundWork(env, workerLogger);
    logger.info("background work runs inside the API (RUN_WORKER_IN_API)");
  } catch (err) {
    if (err instanceof BackgroundWorkRefused) {
      workerLogger.fatal(`refusing to start: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "API listening");
});

function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  server.close(() => {
    Promise.resolve(background?.stop())
      .finally(() => database.close())
      .finally(() => process.exit(0));
  });
  // The background work may be finishing a document (up to the worker's own 30 s).
  setTimeout(() => process.exit(1), background ? 30_000 : 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
