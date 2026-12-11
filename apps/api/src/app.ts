import express, { type Express } from "express";
import helmet from "helmet";
import cors from "cors";
import { API_V1 } from "@owentech/shared";
import type { Env } from "./config/env";
import type { Logger } from "./lib/logger";
import { requestId, requestLogger } from "./middleware/request-context";
import { errorHandler, notFound } from "./middleware/error-handler";
import { healthRouter, type ReadinessCheck } from "./routes/health";

export interface AppDeps {
  env: Pick<Env, "APP_URL" | "NODE_ENV">;
  logger: Logger;
  readinessChecks?: Record<string, ReadinessCheck>;
}

/** Builds the Express app without listening, so tests can drive it with Supertest. */
export function createApp({ env, logger, readinessChecks }: AppDeps): Express {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render/Vercel sit behind one proxy

  app.use(requestId);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(
    cors({
      origin: env.APP_URL,
      credentials: true,
      exposedHeaders: ["X-Request-Id"],
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  app.use(`${API_V1}/health`, healthRouter(readinessChecks));

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
