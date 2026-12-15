import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  BLOCKED_COMPANY_STATUSES,
  COMPANY_SELECTION_HEADER,
  hasPermission,
  type Permission,
} from "@owentech/shared";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import type { TokenVerifier } from "../auth/jwt";
import type { WindowCounter } from "./rate-limit";
import type { AuthUser, CompanyRef, DataStore, ResolvedMembership, TenantContext } from "../tenancy/types";

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthUser;
    memberships?: ResolvedMembership[];
    tenant?: TenantContext;
    tenantCompany?: CompanyRef;
  }
}

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/;

/** 1. Verify the Supabase JWT. Any failure → 401 with no detail about why. */
export function authenticate(verify: TokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const match = BEARER.exec(req.get("authorization") ?? "");
    if (!match?.[1]) return next(new AppError("UNAUTHENTICATED", "Sign in to continue."));
    try {
      req.auth = await verify(match[1]);
      next();
    } catch {
      next(new AppError("UNAUTHENTICATED", "Sign in to continue."));
    }
  };
}

export function requireAuth(req: Request): AuthUser {
  if (!req.auth) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  return req.auth;
}

/** 2. Load the caller's ACTIVE memberships (fresh every request: role changes apply immediately). */
export function resolveMemberships(store: DataStore): RequestHandler {
  return async (req, _res, next) => {
    try {
      const user = requireAuth(req);
      req.memberships = await store.asUser({ userId: user.userId }, (s) => s.listMyMemberships());
      next();
    } catch (err) {
      next(err);
    }
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_KEYS = ["company_id", "companyId"] as const;

type ClaimSource = "header" | "query" | "body";
interface Claim {
  source: ClaimSource;
  value: string;
}

/** Every place a client might name a company. None of them is trusted; each must match a membership. */
export function collectTenantClaims(req: Request): Claim[] {
  const claims: Claim[] = [];
  const push = (source: ClaimSource, v: unknown) => {
    const values = Array.isArray(v) ? v : [v];
    for (const item of values) {
      if (item === undefined || item === null || item === "") continue;
      claims.push({
        source,
        value: typeof item === "string" ? item.trim().toLowerCase() : JSON.stringify(item),
      });
    }
  };
  push("header", req.get(COMPANY_SELECTION_HEADER));
  const query = (req.query ?? {}) as Record<string, unknown>;
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  for (const key of TENANT_KEYS) {
    push("query", query[key]);
    push("body", body[key]);
  }
  return claims;
}

export type TenantResolution =
  | { kind: "ok"; membership: ResolvedMembership }
  | { kind: "no_membership" }
  | { kind: "selection_required" }
  | { kind: "mismatch"; claim: Claim; auditCompanyId: string | null };

/** Pure resolver: memberships + client claims → the one membership to use, or why not. */
export function resolveTenant(memberships: ResolvedMembership[], claims: Claim[]): TenantResolution {
  if (memberships.length === 0) return { kind: "no_membership" };
  const byCompany = new Map(memberships.map((m) => [m.company.id.toLowerCase(), m]));
  const fallback = memberships.length === 1 ? memberships[0]!.company.id : null;

  // Every claim must name one of the caller's own companies, and all claims must agree.
  const first = claims[0];
  for (const claim of claims) {
    if (!UUID.test(claim.value) || !byCompany.has(claim.value) || claim.value !== first!.value) {
      const chosen = first && byCompany.get(first.value);
      return { kind: "mismatch", claim, auditCompanyId: chosen ? chosen.company.id : fallback };
    }
  }
  if (first) return { kind: "ok", membership: byCompany.get(first.value)! };
  if (memberships.length === 1) return { kind: "ok", membership: memberships[0]! };
  return { kind: "selection_required" };
}

/** 3. Build TenantContext from the caller's own membership; reject conflicting client tenant ids (+ audit). */
export function tenantContext(store: DataStore, logger: Logger, auditLimit?: WindowCounter): RequestHandler {
  return async (req, _res, next) => {
    try {
      const user = requireAuth(req);
      const result = resolveTenant(req.memberships ?? [], collectTenantClaims(req));
      switch (result.kind) {
        case "no_membership":
          throw new AppError(
            "NO_ACTIVE_MEMBERSHIP",
            "You are not an active member of any company workspace.",
          );
        case "selection_required":
          throw new AppError("COMPANY_SELECTION_REQUIRED", "Select a company workspace to continue.");
        case "mismatch": {
          const event = {
            action: "security.tenant_mismatch" as const,
            targetType: "company",
            metadata: {
              source: result.claim.source,
              attemptedCompanyId: UUID.test(result.claim.value) ? result.claim.value : "invalid",
            },
            requestId: req.requestId,
          };
          const own = result.auditCompanyId
            ? (req.memberships ?? []).find((m) => m.company.id === result.auditCompanyId)
            : undefined;
          // Bounded: a script hammering other tenants' ids can't flood audit_events (security review M4).
          const audit = auditLimit ? auditLimit.hit(`user:${user.userId}`).allowed : true;
          try {
            if (!audit) {
              logger.warn({ requestId: req.requestId }, "tenant-mismatch audit suppressed (rate limit)");
            } else if (own) {
              await store.asTenant(
                {
                  companyId: own.company.id,
                  userId: user.userId,
                  role: own.role,
                  membershipId: own.membershipId,
                },
                (s) => s.recordAudit(event),
              );
            } else {
              await store.asUser({ userId: user.userId }, (s) => s.recordAudit(event));
            }
          } catch (err) {
            logger.error({ requestId: req.requestId, err }, "failed to write tenant-mismatch audit event");
          }
          logger.warn({ requestId: req.requestId, source: result.claim.source }, "tenant mismatch rejected");
          // M8: critical alert after 10 in 10 minutes (no company or user id in the alert).
          void req.incidents?.record("security.tenant_mismatch", { correlationId: req.requestId });
          throw new AppError("TENANT_MISMATCH", "You do not have access to that company workspace.");
        }
        case "ok": {
          const m = result.membership;
          req.tenant = Object.freeze({
            companyId: m.company.id,
            userId: user.userId,
            role: m.role,
            membershipId: m.membershipId,
          });
          req.tenantCompany = m.company;
          next();
        }
      }
    } catch (err) {
      next(err);
    }
  };
}

/** 4. Suspended/cancelled companies lose access to every tenant route (/me still works). */
export const blockSuspended: RequestHandler = (req, _res, next) => {
  if (!req.tenantCompany || BLOCKED_COMPANY_STATUSES.includes(req.tenantCompany.status)) {
    return next(new AppError("COMPANY_SUSPENDED", "This company workspace is suspended. Contact OwenTech."));
  }
  next();
};

/** 5. Role guard from the single permission map in @owentech/shared. */
export function requirePermission(permission: Permission): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.tenant || !hasPermission(req.tenant.role, permission)) {
      return next(new AppError("FORBIDDEN", "You do not have permission to do that."));
    }
    next();
  };
}

export function requireTenant(req: Request): TenantContext {
  if (!req.tenant) throw new AppError("FORBIDDEN", "You do not have permission to do that.");
  return req.tenant;
}

/**
 * Platform routes: caller must be in platform_admins (checked on the server, again inside each DB function).
 * Denials are audited, but at most `auditLimit` rows per user: audit_events is append-only, so a script calling
 * a platform route in a loop must not be able to write rows without end (security review M1, 2026-12-15).
 */
export function requirePlatformAdmin(
  store: DataStore,
  logger: Logger,
  auditLimit?: WindowCounter,
): RequestHandler {
  return async (req, _res, next) => {
    try {
      const user = requireAuth(req);
      let suppressed = false;
      const ok = await store.asUser({ userId: user.userId }, async (s) => {
        const admin = await s.isPlatformAdmin();
        if (!admin && auditLimit && !auditLimit.hit(`user:${user.userId}`).allowed) {
          suppressed = true;
        } else if (!admin) {
          await s.recordAudit({
            action: "security.platform_access_denied",
            metadata: { route: `${req.method} ${req.baseUrl}${req.route?.path ?? ""}`.slice(0, 120) },
            requestId: req.requestId,
          });
        }
        return admin;
      });
      if (!ok) {
        logger.warn(
          { requestId: req.requestId },
          suppressed ? "platform access denied (audit suppressed: rate limit)" : "platform access denied",
        );
        throw new AppError("FORBIDDEN", "You do not have permission to do that.");
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
