import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AuthUser } from "../tenancy/types";

/** Verifies a bearer token and returns the identity, or throws InvalidTokenError. */
export type TokenVerifier = (token: string) => Promise<AuthUser>;

export class InvalidTokenError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "InvalidTokenError";
  }
}

export interface VerifierOptions {
  supabaseUrl: string;
  /** Key source. Defaults to the project's remote JWKS; unit tests inject a local key set. */
  keys?: JWTVerifyGetKey;
  /** Allowed clock skew in seconds. */
  clockToleranceSec?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Asymmetric algorithms only: never "none", never a shared-secret HMAC.
const ALLOWED_ALGS = ["ES256", "RS256", "EdDSA"];

/**
 * Supabase JWT verification (Technical Spec §6 step 1): signature via the project's JWKS, issuer
 * `${SUPABASE_URL}/auth/v1`, audience `authenticated`, exp/nbf, `sub` must be a UUID.
 */
export function createSupabaseJwtVerifier(opts: VerifierOptions): TokenVerifier {
  const base = opts.supabaseUrl.replace(/\/+$/, "");
  const issuer = `${base}/auth/v1`;
  const keys = opts.keys ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  return async (token: string) => {
    let payload: Record<string, unknown>;
    try {
      const result = await jwtVerify(token, keys, {
        issuer,
        audience: "authenticated",
        algorithms: ALLOWED_ALGS,
        requiredClaims: ["sub", "exp"],
        clockTolerance: opts.clockToleranceSec ?? 5,
      });
      payload = result.payload as Record<string, unknown>;
    } catch (err) {
      if (err instanceof joseErrors.JOSEError) throw new InvalidTokenError(err.code);
      throw new InvalidTokenError("verification_failed");
    }

    const sub = payload.sub;
    if (typeof sub !== "string" || !UUID.test(sub)) throw new InvalidTokenError("invalid_sub");
    if (payload.role !== undefined && payload.role !== "authenticated")
      throw new InvalidTokenError("invalid_role");
    if (payload.is_anonymous === true) throw new InvalidTokenError("anonymous_user");

    const meta = (payload.user_metadata ?? {}) as Record<string, unknown>;
    const rawName =
      typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : null;
    const email =
      typeof payload.email === "string" && payload.email.includes("@") ? payload.email.toLowerCase() : null;

    return {
      userId: sub.toLowerCase(),
      email,
      fullName: rawName ? rawName.trim().slice(0, 200) || null : null,
    };
  };
}
