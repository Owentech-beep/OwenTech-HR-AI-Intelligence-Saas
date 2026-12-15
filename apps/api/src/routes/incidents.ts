import { Router, type RequestHandler } from "express";
import { incidentListStatusSchema, resolveIncidentRequestSchema } from "@owentech/shared";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { IncidentService } from "../incidents/service";
import { authenticate, requireAuth, requirePlatformAdmin } from "../middleware/auth";
import type { RateLimiters } from "../middleware/rate-limit";
import { pathId } from "./tenancy";

export interface IncidentRouterDeps {
  verifier: TokenVerifier;
  tenancyStore: DataStore;
  service: IncidentService;
  logger: Logger;
}

/**
 * M8 incident routes (M8 plan §7), OwenTech platform admins only (checked here AND inside each database
 * function):
 *   GET  /platform/incidents?status=open|resolved|all
 *   POST /platform/incidents/:incidentId/resolve      { note } → 204 (audited)
 *   POST /platform/incidents/:incidentId/retry-alert  → 204 (re-sends a dead-lettered alert; audited)
 * Mounted BEFORE the tenancy router and registers routes only, so other paths pass straight through.
 */
export function incidentRouter(
  { verifier, tenancyStore, service, logger }: IncidentRouterDeps,
  limits: RateLimiters,
): Router {
  const r = Router();
  const platform: RequestHandler[] = [
    authenticate(verifier),
    limits.user,
    requirePlatformAdmin(tenancyStore, logger, limits.platformDeniedAudits),
  ];

  r.get("/platform/incidents", ...platform, async (req, res) => {
    const status = incidentListStatusSchema.parse(req.query.status ?? "open");
    res.json({ incidents: await service.list(requireAuth(req), status) });
  });

  r.post("/platform/incidents/:incidentId/resolve", ...platform, async (req, res) => {
    const id = pathId(req, "incidentId");
    const body = resolveIncidentRequestSchema.parse(req.body ?? {});
    await service.resolve(requireAuth(req), id, body, req.requestId);
    res.status(204).end();
  });

  r.post("/platform/incidents/:incidentId/retry-alert", ...platform, async (req, res) => {
    await service.retryAlert(requireAuth(req), pathId(req, "incidentId"), req.requestId);
    res.status(204).end();
  });

  return r;
}
