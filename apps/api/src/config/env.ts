import { z } from "zod";

/**
 * Server configuration, validated at startup. Only variables needed by the current milestone are
 * required; later milestones add Supabase, AI provider and alerting settings here.
 * Never log this object — it will contain secrets from M2 onwards.
 */
/** Treat an empty placeholder (e.g. `SUPABASE_URL=`) as unset. */
const blankAsUnset = (v: unknown) => (v === "" ? undefined : v);

const modelId = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,63}$/);
const effort = z.enum(["low", "medium", "high"]);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_URL: z.url().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  // M2 — server-only. Never expose through VITE_ variables. Optional here so tooling/tests can load the
  // config; server.ts calls requireServerSecrets() before listening.
  SUPABASE_URL: z.preprocess(blankAsUnset, z.url().optional()),
  SUPABASE_SERVICE_ROLE_KEY: z.preprocess(blankAsUnset, z.string().min(20).optional()),
  DATABASE_URL: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^postgres(ql)?:\/\//)
      .optional(),
  ),
  INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  INVITE_RESEND_COOLDOWN_MINUTES: z.coerce.number().int().min(0).max(1440).default(10),
  // M3 — knowledge base. The bucket (migration 0012) caps uploads at 10 MB, so the API limit may be lower,
  // never higher.
  SUPABASE_STORAGE_BUCKET: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
      .default("hr-knowledge-private"),
  ),
  KNOWLEDGE_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(10).default(10),
  KNOWLEDGE_MAX_PAGES: z.coerce.number().int().min(1).max(2000).default(300),
  // Worker (apps/api/src/worker.ts).
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(60_000).default(2000),
  WORKER_LEASE_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),
  INGEST_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600_000).default(120_000),
  // M4 — embeddings (ADR-006) and retrieval. Server-only key; the vector dimension is fixed at 1024 by the
  // database column, so it is a constant (EMBEDDING_DIMENSION), not a setting.
  VOYAGE_API_KEY: z.preprocess(blankAsUnset, z.string().min(10).optional()),
  VOYAGE_EMBEDDING_MODEL: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
      .default("voyage-4-lite"),
  ),
  VOYAGE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(30_000),
  /** Cosine similarity a passage needs to count as relevant (calibrated with `npm run knowledge:spot-check`). */
  KNOWLEDGE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.35),
  // M5 — HR assistant (ADR-005, M5 plan §5). Server-only key, added by Owen near launch: without it the API
  // runs and the assistant reports itself unavailable (503). Model ids need an active ai_model_prices row.
  ANTHROPIC_API_KEY: z.preprocess(blankAsUnset, z.string().min(10).optional()),
  ANTHROPIC_MODEL_FAST: z.preprocess(blankAsUnset, modelId.default("claude-haiku-5-5")),
  ANTHROPIC_MODEL_QUALITY: z.preprocess(blankAsUnset, modelId.default("claude-sonnet-5-5")),
  AI_EFFORT_FAST: z.preprocess(blankAsUnset, effort.default("low")),
  AI_EFFORT_QUALITY: z.preprocess(blankAsUnset, effort.default("medium")),
  AI_MAX_TOKENS_FAST: z.coerce.number().int().min(500).max(16_000).default(2000),
  AI_MAX_TOKENS_QUALITY: z.coerce.number().int().min(500).max(16_000).default(4000),
  AI_TIMEOUT_MS: z.coerce.number().int().min(5000).max(120_000).default(30_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  AI_ROUTE_WEAK_SIMILARITY: z.coerce.number().min(0).max(1).default(0.45),
  AI_ROUTE_LONG_QUESTION_CHARS: z.coerce.number().int().min(50).max(2000).default(400),
  /** `default`: Anthropic reruns a safety-declined request on its default fallback model (Owen, plan Q2). */
  AI_REFUSAL_FALLBACK: z.preprocess(blankAsUnset, z.enum(["default", "off"]).default("default")),
  // M6 — HR request emails, sent by the worker through Resend. Owen adds the account and a verified sending
  // domain near launch: until both are set, email jobs finish as cancelled / email_not_configured.
  EMAIL_PROVIDER_API_KEY: z.preprocess(blankAsUnset, z.string().min(10).optional()),
  /** e.g. "OwenTech HR <hr@notify.yourdomain.co.za>" (a domain verified in Resend). */
  EMAIL_FROM: z.preprocess(blankAsUnset, z.string().min(3).max(200).optional()),
  EMAIL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  // M8 incident alerts (ADR-008). The worker's notifier posts signed alerts to this private n8n webhook. Unset
  // in development = alerts wait in the outbox (nothing is lost); staging/production refuse to start without
  // them (see alertConfigProblem).
  N8N_INCIDENT_WEBHOOK_URL: z.preprocess(blankAsUnset, z.url().optional()),
  /** Shared HMAC secret, also stored in n8n's Crypto credential. At least 32 characters. */
  N8N_WEBHOOK_SHARED_SECRET: z.preprocess(blankAsUnset, z.string().min(32).max(512).optional()),
  NOTIFIER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(5_000),
  NOTIFIER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
  // M9 retention (Owen, 2026-12-15): conversations with no activity for this many months are deleted by the
  // worker, except those linked to an HR request.
  CONVERSATION_RETENTION_MONTHS: z.coerce.number().int().min(1).max(120).default(12),
  // M10 retention (Owen, 2026-12-17, decisions F3): closed HR requests (with comments) and audit events are
  // deleted after this many months. Never under 36 (the database refuses it too).
  HR_REQUEST_RETENTION_MONTHS: z.coerce.number().int().min(36).max(120).default(36),
  AUDIT_RETENTION_MONTHS: z.coerce.number().int().min(36).max(120).default(36),
  // M10: set by Render to the deployed commit. Shown shortened by /health/live; an odd value is ignored, never
  // a reason to refuse to start.
  RENDER_GIT_COMMIT: z.string().optional(),
  // M10 (Owen, 2026-12-17): on staging's free Render plan (no free background workers) the API also runs the
  // background work. Never in production, where the worker is its own paid service.
  RUN_WORKER_IN_API: z.preprocess(
    blankAsUnset,
    z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  ),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Report variable names only, never values.
    const names = result.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid server configuration for: ${names}`);
  }
  return result.data;
}

/** Variables the running server needs from M2. Reports missing names only, never values. */
export const SERVER_REQUIRED = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DATABASE_URL"] as const;

export type ServerEnv = Env & { [K in (typeof SERVER_REQUIRED)[number]]: string };

export function requireServerSecrets(env: Env): ServerEnv {
  const missing = SERVER_REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing server configuration: ${missing.join(", ")}`);
  // M10: once deployed, the web app's address (the only origin CORS allows) and Supabase must be https.
  if (env.NODE_ENV === "staging" || env.NODE_ENV === "production") {
    const plain = (["APP_URL", "SUPABASE_URL"] as const).filter((k) => !env[k]!.startsWith("https://"));
    if (plain.length) throw new Error(`Must use https:// in ${env.NODE_ENV}: ${plain.join(", ")}`);
  }
  if (env.NODE_ENV === "production" && env.RUN_WORKER_IN_API) {
    throw new Error("RUN_WORKER_IN_API is for staging only: production runs the worker as its own service");
  }
  return env as ServerEnv;
}

/**
 * M8: what is wrong with the alert settings, if anything (names only, never values). Development may run
 * without alerts; staging and production may not, and need an https webhook.
 */
export function alertConfigProblem(env: Env): string | null {
  const url = env.N8N_INCIDENT_WEBHOOK_URL;
  const secret = env.N8N_WEBHOOK_SHARED_SECRET;
  const strict = env.NODE_ENV === "staging" || env.NODE_ENV === "production";
  if (!url && !secret)
    return strict ? "N8N_INCIDENT_WEBHOOK_URL and N8N_WEBHOOK_SHARED_SECRET are not set" : null;
  if (!url) return "N8N_INCIDENT_WEBHOOK_URL is not set";
  if (!secret) return "N8N_WEBHOOK_SHARED_SECRET is not set";
  if (strict && !url.startsWith("https://"))
    return "N8N_INCIDENT_WEBHOOK_URL must use https:// outside development";
  return null;
}

/** True when the notifier can deliver alerts. */
export function alertsConfigured(env: Env): boolean {
  return (
    !!env.N8N_INCIDENT_WEBHOOK_URL && !!env.N8N_WEBHOOK_SHARED_SECRET && alertConfigProblem(env) === null
  );
}
