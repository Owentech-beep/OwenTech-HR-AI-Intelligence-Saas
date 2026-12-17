import express, { type Express } from "express";
import helmet from "helmet";
import cors from "cors";
import { API_V1 } from "@owentech/shared";
import type { Env } from "./config/env";
import type { Logger } from "./lib/logger";
import { requestId, requestLogger } from "./middleware/request-context";
import { errorHandler, notFound } from "./middleware/error-handler";
import { healthRouter, type ReadinessCheck } from "./routes/health";
import { tenancyRouter, type TenancyRouterDeps } from "./routes/tenancy";
import { createRateLimiters, type RateLimitSettings } from "./middleware/rate-limit";
import { knowledgeRouter } from "./routes/knowledge";
import type { KnowledgeService } from "./knowledge/service";
import { plansRouter, type PlansStore } from "./plans/plans";
import { assistantRouter } from "./routes/assistant";
import type { AssistantService } from "./assistant/service";
import { requestsRouter } from "./routes/requests";
import type { RequestService } from "./requests/service";
import { usageRouter } from "./routes/usage";
import { incidentRouter } from "./routes/incidents";
import type { IncidentRecorder } from "./incidents/recorder";
import type { IncidentService } from "./incidents/service";
import type { UsageService } from "./usage/service";

export interface AppDeps {
  env: Pick<Env, "APP_URL" | "NODE_ENV"> & Partial<Pick<Env, "RENDER_GIT_COMMIT">>;
  logger: Logger;
  readinessChecks?: Record<string, ReadinessCheck>;
  /** M2 auth/workspace/platform routes. Omitted only by tests that exercise the bare skeleton. */
  tenancy?: TenancyRouterDeps;
  /** M3 knowledge-base routes (need `tenancy` for authentication and membership resolution). */
  knowledge?: KnowledgeService;
  /** M5 HR assistant routes (need `tenancy`). */
  assistant?: AssistantService;
  /** M6 HR request routes (need `tenancy`). */
  requests?: RequestService;
  /** M7 plans, entitlements, usage and dashboards (need `tenancy`); also guards the other areas' plan features. */
  usage?: UsageService;
  /** M8: records incidents (unexpected errors, tenant mismatches; services get their own). */
  incidents?: IncidentRecorder;
  /** M8: Platform page incident routes (need `tenancy`). */
  incidentService?: IncidentService;
  /** Public price list for the marketing site (GET /plans). */
  plans?: PlansStore;
  /** Overrides for the default rate limits (tests). The limits themselves are always on. */
  rateLimits?: Partial<RateLimitSettings>;
  /** Clock for the rate limiters (tests). */
  now?: () => number;
}

/** Builds the Express app without listening, so tests can drive it with Supertest. */
export function createApp({
  env,
  logger,
  readinessChecks,
  tenancy,
  knowledge,
  assistant,
  requests,
  usage,
  incidents,
  incidentService,
  plans,
  rateLimits,
  now,
}: AppDeps): Express {
  const app = express();
  const limiters = createRateLimiters(rateLimits, now);

  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render/Vercel sit behind one proxy

  app.use(requestId);
  if (incidents) {
    app.use((req, _res, next) => {
      req.incidents = incidents;
      next();
    });
  }
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(
    cors({
      origin: env.APP_URL,
      credentials: true,
      exposedHeaders: ["X-Request-Id"],
      allowedHeaders: ["Authorization", "Content-Type", "X-Request-Id", "X-Company-Id"],
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  app.use(`${API_V1}/health`, healthRouter(readinessChecks, { commit: env.RENDER_GIT_COMMIT }));
  // Per-IP limit for everything else under /api/v1 (health is answered above and never counted).
  app.use(API_V1, limiters.ip);
  // Public, unauthenticated: must be mounted before the tenancy router's catch-all authentication.
  if (plans) app.use(`${API_V1}/plans`, plansRouter(plans));
  // Knowledge first: the tenancy router ends with a catch-all authenticate for unknown paths.
  if (tenancy && knowledge) {
    app.use(
      API_V1,
      knowledgeRouter(
        {
          verifier: tenancy.verifier,
          tenancyStore: tenancy.store,
          service: knowledge,
          logger: tenancy.logger,
          requireFeature: usage?.requireFeature("knowledge"),
        },
        limiters,
      ),
    );
  }
  if (tenancy && assistant) {
    app.use(
      API_V1,
      assistantRouter(
        {
          verifier: tenancy.verifier,
          tenancyStore: tenancy.store,
          service: assistant,
          logger: tenancy.logger,
          requireFeature: usage?.requireFeature("assistant"),
        },
        limiters,
      ),
    );
  }
  if (tenancy && requests) {
    app.use(
      API_V1,
      requestsRouter(
        {
          verifier: tenancy.verifier,
          tenancyStore: tenancy.store,
          service: requests,
          logger: tenancy.logger,
          requireFeature: usage?.requireFeature("hr_requests"),
        },
        limiters,
      ),
    );
  }
  if (tenancy && usage) {
    app.use(
      API_V1,
      usageRouter(
        { verifier: tenancy.verifier, tenancyStore: tenancy.store, service: usage, logger: tenancy.logger },
        limiters,
      ),
    );
  }
  if (tenancy && incidentService) {
    app.use(
      API_V1,
      incidentRouter(
        {
          verifier: tenancy.verifier,
          tenancyStore: tenancy.store,
          service: incidentService,
          logger: tenancy.logger,
        },
        limiters,
      ),
    );
  }
  if (tenancy) app.use(API_V1, tenancyRouter(tenancy, limiters));

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
