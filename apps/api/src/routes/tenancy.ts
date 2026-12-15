import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  acceptInvitationRequestSchema,
  createCompanyRequestSchema,
  createInvitationRequestSchema,
  suspendCompanyRequestSchema,
  updateCompanyRequestSchema,
  updateMemberRequestSchema,
} from "@owentech/shared";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { DataStore } from "../tenancy/types";
import type { TenancyService } from "../tenancy/service";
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

export interface TenancyRouterDeps {
  verifier: TokenVerifier;
  store: DataStore;
  service: TenancyService;
  logger: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emptyBodySchema = z.object({}).strict();

/** Path ids that aren't UUIDs can't exist: 404, same as another tenant's id (no existence leak). */
export function pathId(req: Request, name: string): string {
  const v = req.params[name];
  if (typeof v !== "string" || !UUID.test(v)) {
    throw new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
  }
  return v.toLowerCase();
}

/**
 * M2 auth/workspace/platform routes (plan §6). Middleware order for tenant routes:
 * authenticate → resolve memberships → tenant context (+ mismatch audit) → suspended block → permission.
 */
export function tenancyRouter(
  { verifier, store, service, logger }: TenancyRouterDeps,
  limits: RateLimiters,
): Router {
  const r = Router();
  // Authenticated, then counted against the caller's per-user limit (security review M4).
  const auth: RequestHandler[] = [authenticate(verifier), limits.user];
  const tenant: RequestHandler[] = [
    ...auth,
    resolveMemberships(store),
    tenantContext(store, logger, limits.mismatchAudits),
    blockSuspended,
  ];
  const platform: RequestHandler[] = [
    ...auth,
    requirePlatformAdmin(store, logger, limits.platformDeniedAudits),
  ];

  // ── Identity level (no company selection; x-company-id is ignored here) ──
  r.get("/me", ...auth, async (req, res) => {
    res.json(await service.getMe(requireAuth(req)));
  });

  // Invitation acceptance (docs/api.md). Identity level: the invitee has no membership yet.
  r.get("/invitations/:invitationId", ...auth, limits.invitationActions, async (req, res) => {
    const id = pathId(req, "invitationId");
    res.json(await service.previewInvitation(requireAuth(req), id));
  });

  r.post("/invitations/accept", ...auth, limits.invitationActions, async (req, res) => {
    const body = acceptInvitationRequestSchema.parse(req.body ?? {});
    res.json(
      await service.acceptInvitation(requireAuth(req), body.invitationId.toLowerCase(), req.requestId),
    );
  });

  // ── Tenant routes ──
  r.get("/company", ...tenant, requirePermission("company.read"), async (req, res) => {
    res.json(await service.getCompany(requireTenant(req)));
  });

  r.patch("/company", ...tenant, requirePermission("company.update"), async (req, res) => {
    const body = updateCompanyRequestSchema.parse(req.body ?? {});
    res.json(await service.updateCompany(requireTenant(req), body, req.requestId));
  });

  r.get("/company/members", ...tenant, requirePermission("members.read"), async (req, res) => {
    res.json(await service.listMembers(requireTenant(req)));
  });

  r.patch(
    "/company/members/:membershipId",
    ...tenant,
    requirePermission("members.update"),
    async (req, res) => {
      const id = pathId(req, "membershipId");
      const body = updateMemberRequestSchema.parse(req.body ?? {});
      res.json(await service.updateMember(requireTenant(req), id, body, req.requestId));
    },
  );

  r.post(
    "/company/invitations",
    ...tenant,
    requirePermission("invitations.create"),
    limits.invitations,
    async (req, res) => {
      const body = createInvitationRequestSchema.parse(req.body ?? {});
      const { invitation, created } = await service.createInvitation(requireTenant(req), body, req.requestId);
      res.status(created ? 201 : 200).json(invitation);
    },
  );

  r.delete(
    "/company/invitations/:invitationId",
    ...tenant,
    requirePermission("invitations.revoke"),
    async (req, res) => {
      const id = pathId(req, "invitationId");
      await service.revokeInvitation(requireTenant(req), id, req.requestId);
      res.status(204).end();
    },
  );

  // ── Platform owner (OwenTech): aggregate company data only ──
  r.get("/platform/companies", ...platform, async (req, res) => {
    res.json(await service.platformListCompanies(requireAuth(req), req.requestId));
  });

  r.post("/platform/companies", ...platform, async (req, res) => {
    const body = createCompanyRequestSchema.parse(req.body ?? {});
    res.status(201).json(await service.platformCreateCompany(requireAuth(req), body, req.requestId));
  });

  r.post("/platform/companies/:companyId/suspend", ...platform, async (req, res) => {
    const id = pathId(req, "companyId");
    const body = suspendCompanyRequestSchema.parse(req.body ?? {});
    res.json(await service.platformSetStatus(requireAuth(req), id, "suspended", body.reason, req.requestId));
  });

  r.post("/platform/companies/:companyId/reactivate", ...platform, async (req, res) => {
    const id = pathId(req, "companyId");
    emptyBodySchema.parse(req.body ?? {});
    res.json(await service.platformSetStatus(requireAuth(req), id, "active", null, req.requestId));
  });

  // Anything else under /api/v1 needs a valid token before it can even be told "not found".
  r.use(...auth);

  return r;
}
