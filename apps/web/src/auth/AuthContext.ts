import { createContext, useContext } from "react";

export type AuthStatus = "loading" | "signedOut" | "signedIn" | "unconfigured";

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Result of asking for a magic link. Deliberately doesn't say whether the email has an account. */
export type MagicLinkResult = "sent" | "failed";

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Current access token (refreshed by Supabase when needed), or null when signed out. */
  getAccessToken: () => Promise<string | null>;
  sendMagicLink: (email: string) => Promise<MagicLinkResult>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}
