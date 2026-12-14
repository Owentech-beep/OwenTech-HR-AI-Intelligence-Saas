import { Router, type RequestHandler } from "express";
import {
  createConversationRequestSchema,
  listConversationsQuerySchema,
  messageFeedbackRequestSchema,
  sendMessageRequestSchema,
  updateConversationRequestSchema,
} from "@owentech/shared";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { AssistantService } from "../assistant/service";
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

export interface AssistantRouterDeps {
  verifier: TokenVerifier;
  tenancyStore: DataStore;
  service: AssistantService;
  logger: Logger;
  /** M7: the plan must include this area's feature (checked after the tenant is resolved). */
  requireFeature?: RequestHandler;
}

/**
 * M5 HR assistant routes (Technical Spec §7 "Conversations", M5 plan §4.4). Same tenant chain as M2–M4;
 * every company role holds `assistant.use`. Each person reaches only their own conversations: another user's
 * conversation or message id answers 404, exactly like an id that doesn't exist.
 *
 * Mounted BEFORE the tenancy router and registers routes only, so other paths pass straight through.
 */
export function assistantRouter(
  { verifier, tenancyStore, service, logger, requireFeature }: AssistantRouterDeps,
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
    requirePermission("assistant.use"),
  ];

  r.get("/assistant/status", ...use, (_req, res) => {
    res.json(service.status());
  });

  r.get("/conversations", ...use, async (req, res) => {
    // Tenant claims were already checked by tenantContext; strip them before the strict parse.
    const { company_id: _a, companyId: _b, ...query } = req.query as Record<string, unknown>;
    res.json(await service.list(requireTenant(req), listConversationsQuerySchema.parse(query)));
  });

  r.post("/conversations", ...use, async (req, res) => {
    const body = createConversationRequestSchema.parse(req.body ?? {});
    res.status(201).json({ conversation: await service.create(requireTenant(req), body) });
  });

  r.get("/conversations/:conversationId", ...use, async (req, res) => {
    res.json(await service.get(requireTenant(req), pathId(req, "conversationId")));
  });

  r.patch("/conversations/:conversationId", ...use, async (req, res) => {
    const id = pathId(req, "conversationId");
    const body = updateConversationRequestSchema.parse(req.body ?? {});
    res.json({ conversation: await service.update(requireTenant(req), id, body) });
  });

  r.post(
    "/conversations/:conversationId/messages",
    ...use,
    limits.assistantUser,
    limits.assistantCompany,
    async (req, res) => {
      const id = pathId(req, "conversationId");
      const body = sendMessageRequestSchema.parse(req.body ?? {});
      res.status(201).json(await service.sendMessage(requireTenant(req), id, body, req.requestId));
    },
  );

  r.post("/messages/:messageId/feedback", ...use, async (req, res) => {
    const id = pathId(req, "messageId");
    const body = messageFeedbackRequestSchema.parse(req.body ?? {});
    res.json(await service.feedback(requireTenant(req), id, body));
  });

  return r;
}
