import { Router, type RequestHandler } from "express";
import { addUsageBlockRequestSchema, setSubscriptionRequestSchema } from "@owentech/shared";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { UsageService } from "../usage/service";
import {
  authenticate,
  blockSuspended,
  requireAuth,
  requirePermission,
  requirePlatformAdmin,
  requireTenant,
  resolveMemberships,
  tenantContext,
} from "../middleware/auth";
import type { RateLimiters } from "../middleware/rate-limit";
import { pathId } from "./tenancy";

export interface UsageRouterDeps {
  verifier: TokenVerifier;
  tenancyStore: DataStore;
  service: UsageService;
  logger: Logger;
}

/**
 * M7 usage routes (M7 plan §7).
 *
 * Tenant (same chain as M2–M6):
 *   GET /company/entitlements  every member: plan features and whether AI is available (no numbers);
 *   GET /company/usage         usage.read (company admins, HR managers): plan, seats, units this month;
 *   GET /company/dashboard     usage.read: totals and safe labels only (PRD §5.5).
 * Platform (OwenTech; platform_admins, checked here AND inside each database function):
 *   GET  /platform/usage, GET /platform/health,
 *   PUT  /platform/companies/:companyId/subscription,
 *   GET|POST /platform/companies/:companyId/usage-blocks, POST …/usage-blocks/:blockId/void.
 * Platform responses are aggregates: no conversations, documents, requests or member names.
 *
 * Mounted BEFORE the tenancy router and registers routes only, so other paths pass straight through.
 */
export function usageRouter(
  { verifier, tenancyStore, service, logger }: UsageRouterDeps,
  limits: RateLimiters,
): Router {
  const r = Router();
  const tenant: RequestHandler[] = [
    authenticate(verifier),
    limits.user,
    resolveMemberships(tenancyStore),
    tenantContext(tenancyStore, logger, limits.mismatchAudits),
    blockSuspended,
  ];
  const usageRead = [...tenant, requirePermission("usage.read"), service.requireFeature("usage_dashboard")];
  const platform: RequestHandler[] = [
    authenticate(verifier),
    limits.user,
    requirePlatformAdmin(tenancyStore, logger, limits.platformDeniedAudits),
  ];

  r.get("/company/entitlements", ...tenant, async (req, res) => {
    res.json(await service.entitlements(requireTenant(req)));
  });

  r.get("/company/usage", ...usageRead, async (req, res) => {
    res.json(await service.companyUsage(requireTenant(req)));
  });

  r.get("/company/dashboard", ...usageRead, async (req, res) => {
    res.json(await service.dashboard(requireTenant(req)));
  });

  r.get("/platform/usage", ...platform, async (req, res) => {
    res.json(await service.platformUsage(requireAuth(req), req.requestId));
  });

  r.get("/platform/health", ...platform, async (req, res) => {
    res.json(await service.platformHealth(requireAuth(req)));
  });

  r.put("/platform/companies/:companyId/subscription", ...platform, async (req, res) => {
    const id = pathId(req, "companyId");
    const body = setSubscriptionRequestSchema.parse(req.body ?? {});
    await service.setSubscription(requireAuth(req), id, body, req.requestId);
    res.status(204).end();
  });

  r.get("/platform/companies/:companyId/usage-blocks", ...platform, async (req, res) => {
    res.json(await service.listUsageBlocks(requireAuth(req), pathId(req, "companyId")));
  });

  r.post("/platform/companies/:companyId/usage-blocks", ...platform, async (req, res) => {
    const id = pathId(req, "companyId");
    const body = addUsageBlockRequestSchema.parse(req.body ?? {});
    res.status(201).json({ block: await service.addUsageBlock(requireAuth(req), id, body, req.requestId) });
  });

  r.post("/platform/companies/:companyId/usage-blocks/:blockId/void", ...platform, async (req, res) => {
    const id = pathId(req, "companyId");
    const blockId = pathId(req, "blockId");
    await service.voidUsageBlock(requireAuth(req), id, blockId, req.requestId);
    res.status(204).end();
  });

  return r;
}
