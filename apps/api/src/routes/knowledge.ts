import { Router, type RequestHandler } from "express";
import { z } from "zod";
import {
  createDocumentRequestSchema,
  createDocumentVersionRequestSchema,
  knowledgeSearchRequestSchema,
  listDocumentsQuerySchema,
  updateDocumentRequestSchema,
} from "@owentech/shared";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { KnowledgeService } from "../knowledge/service";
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

export interface KnowledgeRouterDeps {
  verifier: TokenVerifier;
  /** Membership resolution (M2 tenancy store). */
  tenancyStore: DataStore;
  service: KnowledgeService;
  logger: Logger;
  /** M7: the plan must include this area's feature (checked after the tenant is resolved). */
  requireFeature?: RequestHandler;
}

const emptyBodySchema = z.object({}).strict();

/**
 * M3/M4 knowledge-base routes (Technical Spec §7 "Knowledge base"). Same tenant chain as M2:
 * authenticate → per-user limit → memberships → tenant context (+ mismatch audit) → suspended block →
 * permission. Only company admins and HR managers hold knowledge.read / knowledge.manage.
 *
 * Mounted BEFORE the tenancy router, and registers routes only (no router-level middleware), so requests for
 * other paths pass straight through.
 */
export function knowledgeRouter(
  { verifier, tenancyStore, service, logger, requireFeature }: KnowledgeRouterDeps,
  limits: RateLimiters,
): Router {
  const r = Router();
  const tenant: RequestHandler[] = [
    authenticate(verifier),
    limits.user,
    resolveMemberships(tenancyStore),
    tenantContext(tenancyStore, logger, limits.mismatchAudits),
    blockSuspended,
    ...(requireFeature ? [requireFeature] : []),
  ];
  const read = [...tenant, requirePermission("knowledge.read")];
  const manage = [...tenant, requirePermission("knowledge.manage")];
  const base = "/knowledge/documents";

  r.get(base, ...read, async (req, res) => {
    // Tenant claims (company_id/companyId) were already checked by tenantContext; strip them before the strict parse.
    const { company_id: _a, companyId: _b, ...query } = req.query as Record<string, unknown>;
    const q = listDocumentsQuerySchema.parse(query);
    res.json(await service.list(requireTenant(req), q.includeArchived === "true"));
  });

  r.post(base, ...manage, limits.uploads, async (req, res) => {
    const body = createDocumentRequestSchema.parse(req.body ?? {});
    res.status(201).json(await service.create(requireTenant(req), body, req.requestId));
  });

  r.get(`${base}/:documentId`, ...read, async (req, res) => {
    res.json(await service.get(requireTenant(req), pathId(req, "documentId")));
  });

  r.patch(`${base}/:documentId`, ...manage, async (req, res) => {
    const id = pathId(req, "documentId");
    const body = updateDocumentRequestSchema.parse(req.body ?? {});
    res.json(await service.update(requireTenant(req), id, body, req.requestId));
  });

  r.delete(`${base}/:documentId`, ...manage, async (req, res) => {
    await service.archive(requireTenant(req), pathId(req, "documentId"), req.requestId);
    res.status(204).end();
  });

  r.post(`${base}/:documentId/ingest`, ...manage, async (req, res) => {
    const id = pathId(req, "documentId");
    emptyBodySchema.parse(req.body ?? {});
    res.status(202).json(await service.requestIngest(requireTenant(req), id, req.requestId));
  });

  // M4: admin "Test search". Counts against a per-company limit (each search calls the embedding provider).
  r.post("/knowledge/search", ...read, limits.searches, async (req, res) => {
    const body = knowledgeSearchRequestSchema.parse(req.body ?? {});
    res.json(await service.search(requireTenant(req), body, req.requestId));
  });

  r.post(`${base}/:documentId/versions`, ...manage, limits.uploads, async (req, res) => {
    const id = pathId(req, "documentId");
    const body = createDocumentVersionRequestSchema.parse(req.body ?? {});
    res.status(201).json(await service.createVersion(requireTenant(req), id, body, req.requestId));
  });

  return r;
}
