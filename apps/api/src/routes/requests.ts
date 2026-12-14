import { Router, type RequestHandler } from "express";
import {
  createHrRequestCommentSchema,
  createHrRequestSchema,
  listHrRequestsQuerySchema,
  updateHrRequestSchema,
} from "@owentech/shared";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { RequestService } from "../requests/service";
import {
  authenticate,
  blockSuspended,
  requirePermission,
  requireTenant,
  resolveMemberships,
  tenantContext,
} from "../middleware/auth";
import type { RateLimiters } from "../middleware/rate-limit";
import { pathId } from "./tenancy";

export interface RequestRouterDeps {
  verifier: TokenVerifier;
  tenancyStore: DataStore;
  service: RequestService;
  logger: Logger;
  /** M7: the plan must include this area's feature (checked after the tenant is resolved). */
  requireFeature?: RequestHandler;
}

/**
 * M6 HR request routes (Technical Spec §7 "HR requests", M6 plan §6). Same tenant chain as M2–M5. Everyone
 * holds `requests.create` and sees their own requests; `requests.manage` (company admins, HR managers) sees and
 * handles the whole company's. A request the caller can't see answers 404, exactly like one that doesn't exist.
 *
 * Mounted BEFORE the tenancy router and registers routes only, so other paths pass straight through.
 */
export function requestsRouter(
  { verifier, tenancyStore, service, logger, requireFeature }: RequestRouterDeps,
  limits: RateLimiters,
): Router {
  const r = Router();
  const use: RequestHandler[] = [
    authenticate(verifier),
    limits.user,
    resolveMemberships(tenancyStore),
    tenantContext(tenancyStore, logger, limits.mismatchAudits),
    blockSuspended,
    ...(requireFeature ? [requireFeature] : []),
    requirePermission("requests.create"),
  ];

  r.get("/hr-requests", ...use, async (req, res) => {
    // Tenant claims were already checked by tenantContext; strip them before the strict parse.
    const { company_id: _a, companyId: _b, ...query } = req.query as Record<string, unknown>;
    res.json(await service.list(requireTenant(req), listHrRequestsQuerySchema.parse(query)));
  });

  r.post("/hr-requests", ...use, limits.requestCreates, async (req, res) => {
    const body = createHrRequestSchema.parse(req.body ?? {});
    const out = await service.create(requireTenant(req), body, req.requestId);
    res.status(out.status).json(out.body);
  });

  // Registered before /:requestId so "assignees" is never read as an id.
  r.get("/hr-requests/assignees", ...use, requirePermission("requests.manage"), async (req, res) => {
    res.json(await service.assignees(requireTenant(req)));
  });

  r.get("/hr-requests/:requestId", ...use, async (req, res) => {
    res.json(await service.get(requireTenant(req), pathId(req, "requestId")));
  });

  r.patch("/hr-requests/:requestId", ...use, async (req, res) => {
    const id = pathId(req, "requestId");
    const body = updateHrRequestSchema.parse(req.body ?? {});
    res.json(await service.update(requireTenant(req), id, body, req.requestId));
  });

  r.post("/hr-requests/:requestId/comments", ...use, limits.requestComments, async (req, res) => {
    const id = pathId(req, "requestId");
    const body = createHrRequestCommentSchema.parse(req.body ?? {});
    res.status(201).json(await service.comment(requireTenant(req), id, body, req.requestId));
  });

  return r;
}
