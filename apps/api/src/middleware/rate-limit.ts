import type { Request, RequestHandler } from "express";
import { AppError } from "../lib/app-error";

/**
 * Fixed-window rate limits (security review M4, threat model T16).
 *
 * In-memory and per process: correct for the MVP's single API instance. When the API runs on more than one
 * instance, move the counters to Postgres or Redis (same interface) or the limits multiply by the instance
 * count.
 */
export interface RateRule {
  limit: number;
  windowMs: number;
}

export interface RateLimitSettings {
  /** Every /api/v1 request except health, per client IP (before authentication). */
  ip: RateRule;
  /** Every authenticated request, per user. */
  user: RateRule;
  /** POST /company/invitations, per company (each one can send an email and create an auth user). */
  invitationsPerCompany: RateRule;
  /** GET /invitations/:id and POST /invitations/accept together, per user. */
  invitationActionsPerUser: RateRule;
  /** POST /knowledge/documents and /versions together, per company (each creates a signed upload URL). */
  uploadsPerCompany: RateRule;
  /** POST /knowledge/search, per company (each one calls the embedding provider). */
  searchesPerCompany: RateRule;
  /** POST /conversations/:id/messages, per user (each one can call the embedding and chat models). */
  assistantMessagesPerUser: RateRule;
  /** POST /conversations/:id/messages, per company (bounds AI spend until the M7 quotas). */
  assistantMessagesPerCompany: RateRule;
  /** M6: POST /hr-requests, per user (each one can email the company's HR team). */
  requestCreatesPerUser: RateRule;
  /** M6: POST /hr-requests/:id/comments, per user (each one can send an email). */
  requestCommentsPerUser: RateRule;
  /** Tenant-mismatch audit rows per user; further mismatches are still rejected, just not audited again. */
  mismatchAuditsPerUser: RateRule;
  /** Denied platform-route audit rows per user; further denials are still refused, just not audited again. */
  platformDeniedAuditsPerUser: RateRule;
}

const MINUTE = 60_000;

export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  ip: { limit: 300, windowMs: MINUTE },
  user: { limit: 120, windowMs: MINUTE },
  invitationsPerCompany: { limit: 100, windowMs: 60 * MINUTE },
  invitationActionsPerUser: { limit: 30, windowMs: 10 * MINUTE },
  uploadsPerCompany: { limit: 60, windowMs: 60 * MINUTE },
  searchesPerCompany: { limit: 120, windowMs: 60 * MINUTE },
  assistantMessagesPerUser: { limit: 20, windowMs: 10 * MINUTE },
  assistantMessagesPerCompany: { limit: 300, windowMs: 60 * MINUTE },
  requestCreatesPerUser: { limit: 10, windowMs: 60 * MINUTE },
  requestCommentsPerUser: { limit: 60, windowMs: 60 * MINUTE },
  mismatchAuditsPerUser: { limit: 20, windowMs: 10 * MINUTE },
  platformDeniedAuditsPerUser: { limit: 20, windowMs: 10 * MINUTE },
};

export interface HitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export class WindowCounter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly rule: RateRule,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {}

  hit(key: string): HitResult {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= t) {
      if (!w && this.windows.size >= this.maxKeys) this.evict(t);
      w = { count: 0, resetAt: t + this.rule.windowMs };
      this.windows.set(key, w);
    }
    w.count += 1;
    return {
      allowed: w.count <= this.rule.limit,
      retryAfterSec: Math.max(1, Math.ceil((w.resetAt - t) / 1000)),
    };
  }

  get size(): number {
    return this.windows.size;
  }

  /** Bounded memory: drop expired windows, then the oldest tenth (Map keeps insertion order). */
  private evict(t: number) {
    for (const [k, w] of this.windows) if (w.resetAt <= t) this.windows.delete(k);
    if (this.windows.size < this.maxKeys) return;
    let drop = Math.ceil(this.maxKeys / 10);
    for (const k of this.windows.keys()) {
      if (drop-- <= 0) break;
      this.windows.delete(k);
    }
  }
}

/** 429 RATE_LIMITED with Retry-After once `key(req)` has used up its window. A null key is not limited. */
export function rateLimit(
  counter: WindowCounter,
  key: (req: Request) => string | null | undefined,
): RequestHandler {
  return (req, res, next) => {
    const k = key(req);
    if (!k) return next();
    const r = counter.hit(k);
    if (!r.allowed) {
      res.setHeader("Retry-After", String(r.retryAfterSec));
      return next(new AppError("RATE_LIMITED", "Too many requests. Please wait a moment and try again."));
    }
    next();
  };
}

export interface RateLimiters {
  ip: RequestHandler;
  user: RequestHandler;
  invitations: RequestHandler;
  invitationActions: RequestHandler;
  uploads: RequestHandler;
  searches: RequestHandler;
  assistantUser: RequestHandler;
  assistantCompany: RequestHandler;
  requestCreates: RequestHandler;
  requestComments: RequestHandler;
  mismatchAudits: WindowCounter;
  platformDeniedAudits: WindowCounter;
}

export function createRateLimiters(
  overrides: Partial<RateLimitSettings> = {},
  now: () => number = Date.now,
): RateLimiters {
  const s = { ...DEFAULT_RATE_LIMITS, ...overrides };
  return {
    ip: rateLimit(new WindowCounter(s.ip, now), (req) => `ip:${req.ip ?? "unknown"}`),
    user: rateLimit(new WindowCounter(s.user, now), (req) => req.auth && `user:${req.auth.userId}`),
    invitations: rateLimit(
      new WindowCounter(s.invitationsPerCompany, now),
      (req) => req.tenant && `company:${req.tenant.companyId}`,
    ),
    invitationActions: rateLimit(
      new WindowCounter(s.invitationActionsPerUser, now),
      (req) => req.auth && `user:${req.auth.userId}`,
    ),
    uploads: rateLimit(
      new WindowCounter(s.uploadsPerCompany, now),
      (req) => req.tenant && `company:${req.tenant.companyId}`,
    ),
    searches: rateLimit(
      new WindowCounter(s.searchesPerCompany, now),
      (req) => req.tenant && `company:${req.tenant.companyId}`,
    ),
    assistantUser: rateLimit(
      new WindowCounter(s.assistantMessagesPerUser, now),
      (req) => req.tenant && `user:${req.tenant.companyId}:${req.tenant.userId}`,
    ),
    assistantCompany: rateLimit(
      new WindowCounter(s.assistantMessagesPerCompany, now),
      (req) => req.tenant && `company:${req.tenant.companyId}`,
    ),
    requestCreates: rateLimit(
      new WindowCounter(s.requestCreatesPerUser, now),
      (req) => req.tenant && `user:${req.tenant.companyId}:${req.tenant.userId}`,
    ),
    requestComments: rateLimit(
      new WindowCounter(s.requestCommentsPerUser, now),
      (req) => req.tenant && `user:${req.tenant.companyId}:${req.tenant.userId}`,
    ),
    mismatchAudits: new WindowCounter(s.mismatchAuditsPerUser, now),
    platformDeniedAudits: new WindowCounter(s.platformDeniedAuditsPerUser, now),
  };
}
