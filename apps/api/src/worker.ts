import { loadEnv, requireServerSecrets } from "./config/env";
import { createLogger } from "./lib/logger";
import { BackgroundWorkRefused, startBackgroundWork, type BackgroundWork } from "./worker/start";

/**
 * Worker process entry point (ADR-007): `npm run dev:worker` / `npm run start:worker`.
 * Uses the same restricted DATABASE_URL login as the API and switches to the RLS-bound app_worker role.
 * The work itself is in `worker/start.ts`, shared with the API's RUN_WORKER_IN_API mode (staging only, M10).
 */
const env = requireServerSecrets(loadEnv());
const logger = createLogger(env.LOG_LEVEL, "worker");

if (env.RUN_WORKER_IN_API) {
  // The API is already doing this work; a second copy would only compete for the same jobs.
  logger.warn(
    "RUN_WORKER_IN_API is set: the API runs the background work, so this worker process is not needed",
  );
}

let work: BackgroundWork;
try {
  work = await startBackgroundWork(env, logger);
} catch (err) {
  if (err instanceof BackgroundWorkRefused) {
    logger.fatal(`refusing to start: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

async function shutdown(signal: string) {
  logger.info({ signal }, "worker shutting down");
  setTimeout(() => process.exit(1), 30_000).unref();
  await work.stop();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
