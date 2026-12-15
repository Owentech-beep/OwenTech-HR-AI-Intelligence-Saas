import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { createLogger } from "../../src/lib/logger";
import { createApp } from "../../src/app";
import type { RateLimitSettings } from "../../src/middleware/rate-limit";
import { createSupabaseJwtVerifier } from "../../src/auth/jwt";
import type { InviteMailer } from "../../src/auth/invite-mailer";
import { createTenancyService } from "../../src/tenancy/service";
import type { DataStore } from "../../src/tenancy/types";
import { createKnowledgeService } from "../../src/knowledge/service";
import type { KnowledgeStore } from "../../src/knowledge/types";
import type { DocumentStorage } from "../../src/knowledge/storage";
import type { EmbeddingProvider } from "../../src/ai/embeddings";
import { createAssistantService, type AssistantConfig } from "../../src/assistant/service";
import type { AssistantStore } from "../../src/assistant/types";
import type { ChatModelProvider } from "../../src/ai/chat-provider";
import { createRequestService } from "../../src/requests/service";
import type { RequestStore } from "../../src/requests/types";
import { createUsageService } from "../../src/usage/service";
import { FakeUsageWorld } from "./fake-usage";
import type { UsageStore } from "../../src/usage/types";
import { FakeIncidentWorld } from "./fake-incidents";
import { createIncidentService } from "../../src/incidents/service";

export const TEST_ASSISTANT_CONFIG: AssistantConfig = {
  fastModel: "claude-haiku-5-5",
  qualityModel: "claude-sonnet-5-5",
  effortFast: "low",
  effortQuality: "medium",
  maxTokensFast: 2000,
  maxTokensQuality: 4000,
  routing: { weakSimilarity: 0.45, longQuestionChars: 400 },
  maxPassages: 6,
};

export const TEST_SUPABASE_URL = "https://test-project.supabase.example";
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;

/** A locally generated ES256 key pair standing in for the Supabase project's JWKS. */
export async function createTestKeys() {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "ES256", use: "sig" };
  const jwks = createLocalJWKSet({ keys: [jwk] });

  async function sign(
    claims: JWTPayload & Record<string, unknown>,
    opts: { expiresIn?: string | number } = {},
  ) {
    const jwt = new SignJWT({ role: "authenticated", ...claims })
      .setProtectedHeader({ alg: "ES256", kid: "test-key" })
      .setIssuedAt()
      .setExpirationTime(opts.expiresIn ?? "1h");
    if (claims.iss === undefined) jwt.setIssuer(TEST_ISSUER);
    if (claims.aud === undefined) jwt.setAudience("authenticated");
    return jwt.sign(privateKey);
  }

  return { jwks, sign, privateKey };
}

export class FakeMailer implements InviteMailer {
  sent: { email: string; invitationId: string }[] = [];
  fail = false;
  async sendInvite(input: { email: string; invitationId: string }) {
    if (this.fail) throw new Error("smtp down");
    this.sent.push(input);
    return "sent" as const;
  }
}

export async function buildTestApp(
  store: DataStore,
  opts: {
    now?: () => Date;
    rateLimits?: Partial<RateLimitSettings>;
    /** M3: mount the knowledge routes over this store and storage. */
    knowledge?: {
      store: KnowledgeStore;
      storage: DocumentStorage;
      maxUploadBytes?: number;
      /** M4: query embedder for search (default: none configured → search answers 503). */
      embedder?: EmbeddingProvider;
      minSimilarity?: number;
    };
    /** M5: mount the assistant routes (needs `knowledge` for retrieval). */
    assistant?: {
      store: AssistantStore;
      /** Omitted = no ANTHROPIC_API_KEY (the assistant reports itself unavailable). */
      provider?: ChatModelProvider;
      config?: Partial<AssistantConfig>;
    };
    /** M6: mount the HR request routes. */
    requests?: { store: RequestStore };
    /** M7: plans and usage (default: every company on Essential with nothing used). */
    usage?: FakeUsageWorld;
    /** M9: use this usage store (e.g. PgUsageStore) instead of the fake world's. */
    usageStore?: UsageStore;
    /** M8: captured incident reports and platform incidents (default: a fresh, empty world). */
    incidents?: FakeIncidentWorld;
  } = {},
) {
  const keys = await createTestKeys();
  const logger = createLogger(process.env.TEST_LOG_LEVEL ?? "silent", "api-test"); // TEST_LOG_LEVEL=error to debug a 500
  const mailer = new FakeMailer();
  const service = createTenancyService({
    store,
    mailer,
    logger,
    config: { inviteTtlHours: 168, inviteResendCooldownMinutes: 10 },
    now: opts.now,
  });
  const usageWorld = opts.usage ?? new FakeUsageWorld();
  const usage = createUsageService({
    store: opts.usageStore ?? usageWorld.store(),
    logger,
    featureCacheMs: 0,
  });
  const incidentWorld = opts.incidents ?? new FakeIncidentWorld();
  const incidents = incidentWorld.recorder();
  const knowledge = opts.knowledge
    ? createKnowledgeService({
        store: opts.knowledge.store,
        storage: opts.knowledge.storage,
        logger,
        usage: usage.gate,
        incidents,
        config: {
          maxUploadBytes: opts.knowledge.maxUploadBytes ?? 10 * 1024 * 1024,
          minSimilarity: opts.knowledge.minSimilarity,
        },
        ...(opts.knowledge.embedder ? { embedder: opts.knowledge.embedder } : {}),
        now: opts.now,
      })
    : undefined;
  const assistant =
    opts.assistant && knowledge
      ? createAssistantService({
          store: opts.assistant.store,
          knowledge,
          usage: usage.gate,
          incidents,
          logger,
          config: { ...TEST_ASSISTANT_CONFIG, ...opts.assistant.config },
          ...(opts.assistant.provider ? { provider: opts.assistant.provider } : {}),
          now: opts.now,
        })
      : undefined;
  const requests = opts.requests
    ? createRequestService({ store: opts.requests.store, logger, now: opts.now })
    : undefined;
  const app = createApp({
    env: { APP_URL: "http://localhost:5173", NODE_ENV: "test" },
    logger,
    rateLimits: opts.rateLimits,
    now: opts.now ? () => opts.now!().getTime() : undefined,
    tenancy: {
      verifier: createSupabaseJwtVerifier({ supabaseUrl: TEST_SUPABASE_URL, keys: keys.jwks }),
      store,
      service,
      logger,
    },
    knowledge,
    assistant,
    requests,
    usage,
    incidents,
    incidentService: createIncidentService({ store: incidentWorld.store() }),
  });
  const tokenFor = (user: { id: string; email: string }) => keys.sign({ sub: user.id, email: user.email });
  return { app, mailer, keys, tokenFor, usage: usageWorld, incidents: incidentWorld };
}
