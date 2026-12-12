import { createContext, useContext } from "react";

export type AuthStatus = "loading" | "signedOut" | "signedIn" | "unconfigured";

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Result of asking for a magic link. Deliberately doesn't say whether the email has an account. */
export type MagicLinkResult = "sent" | "failed";

/** Email link types /auth/confirm accepts (Supabase `verifyOtp` types for invite and magic-link emails). */
export const EMAIL_LINK_TYPES = ["invite", "email", "magiclink"] as const;
export type EmailLinkType = (typeof EMAIL_LINK_TYPES)[number];

/** `invalid`: the link is expired, already used or malformed. `failed`: network/server trouble, try again. */
export type VerifyLinkResult = "ok" | "invalid" | "failed";

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Current access token (refreshed by Supabase when needed), or null when signed out. */
  getAccessToken: () => Promise<string | null>;
  /** `nextPath` is where the emailed link lands after sign-in (same-site paths only). Defaults to `/`. */
  sendMagicLink: (email: string, nextPath?: string) => Promise<MagicLinkResult>;
  /** Exchanges an emailed one-time `token_hash` for a session (used by /auth/confirm). */
  verifyEmailLink: (tokenHash: string, type: EmailLinkType) => Promise<VerifyLinkResult>;
  /**
   * Signs in with the tokens a default Supabase email link puts in the URL #hash (used by /auth/confirm).
   * Supabase checks them on its server first, so made-up tokens are refused.
   */
  adoptLinkSession: (accessToken: string, refreshToken: string) => Promise<VerifyLinkResult>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}
