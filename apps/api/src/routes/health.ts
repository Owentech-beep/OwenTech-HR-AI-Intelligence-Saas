import { Router } from "express";
import type { HealthLive, HealthReady } from "@owentech/shared";

export type ReadinessCheck = () => Promise<boolean>;

/**
 * M10: the deployed commit, shortened to 7 hex characters so smoke tests and the deploy workflow can see which
 * version is live. Anything that isn't a git commit hash is dropped rather than echoed.
 */
export function shortCommit(sha: string | undefined): string | undefined {
  const s = sha?.trim().toLowerCase();
  return s && /^[0-9a-f]{7,40}$/.test(s) ? s.slice(0, 7) : undefined;
}

/** How long one readiness answer is reused (ms). */
export const READY_CACHE_MS = 2_000;

/**
 * Liveness: the process is up. Readiness: dependencies are reachable.
 * Responses expose check names and ok/fail only — never configuration, errors or customer data.
 * /ready is public and not rate limited (load balancers call it), so its answer is reused for READY_CACHE_MS
 * and concurrent calls share one run: a flood can't tie up the database pool (security review L5).
 */
export function healthRouter(
  checks: Record<string, ReadinessCheck> = {},
  {
    cacheMs = READY_CACHE_MS,
    now = Date.now,
    commit,
  }: { cacheMs?: number; now?: () => number; commit?: string } = {},
): Router {
  const version = shortCommit(commit);
  const router = Router();
  let cached: { at: number; body: HealthReady } | null = null;
  let running: Promise<HealthReady> | null = null;

  async function runChecks(): Promise<HealthReady> {
    const results: HealthReady["checks"] = {};
    await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          results[name] = (await check()) ? "ok" : "fail";
        } catch {
          results[name] = "fail";
        }
      }),
    );
    const ready = Object.values(results).every((r) => r !== "fail");
    return { status: ready ? "ready" : "not_ready", checks: results };
  }

  router.get("/live", (_req, res) => {
    const body: HealthLive = version ? { status: "ok", version } : { status: "ok" };
    res.json(body);
  });

  router.get("/ready", async (_req, res) => {
    let body: HealthReady;
    if (cached && now() - cached.at < cacheMs) {
      body = cached.body;
    } else {
      running ??= runChecks().finally(() => {
        running = null;
      });
      body = await running;
      cached = { at: now(), body };
    }
    res.status(body.status === "ready" ? 200 : 503).json(body);
  });

  return router;
}
