import { loadEnv, requireServerSecrets } from "./config/env";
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

const knowledge = createKnowledgeService({
  store: new PgKnowledgeStore(database),
  storage: createSupabaseDocumentStorage({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: env.SUPABASE_STORAGE_BUCKET,
  }),
  logger,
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

const app = createApp({
  env,
  logger,
  readinessChecks: { database: () => database.ping() },
  tenancy: {
    verifier: createSupabaseJwtVerifier({ supabaseUrl: env.SUPABASE_URL }),
    store,
    service,
    logger,
  },
  knowledge,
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

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "API listening");
});

function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  server.close(() => {
    database.close().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
