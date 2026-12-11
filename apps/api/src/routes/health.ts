import { Router } from "express";
import type { HealthLive, HealthReady } from "@owentech/shared";

export type ReadinessCheck = () => Promise<boolean>;

/**
 * Liveness: the process is up. Readiness: dependencies are reachable.
 * Responses expose check names and ok/fail only — never configuration, errors or customer data.
 */
export function healthRouter(checks: Record<string, ReadinessCheck> = {}): Router {
  const router = Router();

  router.get("/live", (_req, res) => {
    const body: HealthLive = { status: "ok" };
    res.json(body);
  });

  router.get("/ready", async (_req, res) => {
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
    const body: HealthReady = { status: ready ? "ready" : "not_ready", checks: results };
    res.status(ready ? 200 : 503).json(body);
  });

  return router;
}
