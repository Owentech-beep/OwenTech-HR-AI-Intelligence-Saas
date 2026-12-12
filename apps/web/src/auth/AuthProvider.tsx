import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { isAuthRetryableFetchError, type AuthError, type Session } from "@supabase/supabase-js";
import { getSupabase } from "../lib/supabase";
import { clearSelectedCompanyId } from "../lib/companySelection";
import { AuthContext, type AuthContextValue, type AuthStatus, type MagicLinkResult } from "./AuthContext";

/**
 * Only transient problems (network, rate limit, server error) are shown as failures. Anything else
 * (e.g. "signups not allowed" for an unknown address) is reported as "sent", so the sign-in form never
 * reveals whether an email has an account.
 */
function isTransient(error: AuthError): boolean {
  const status = error.status ?? 0;
  return (
    isAuthRetryableFetchError(error) ||
    status === 0 ||
    status === 429 ||
    status >= 500 ||
    error.code === "over_email_send_rate_limit" ||
    error.code === "over_request_rate_limit"
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = getSupabase();
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<AuthStatus>(supabase ? "loading" : "unconfigured");

  useEffect(() => {
    if (!supabase) return;
    // Fires INITIAL_SESSION first (after any magic-link code in the URL is exchanged), then every change.
    // Keep this callback synchronous: awaiting Supabase calls inside it can deadlock the auth client.
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setStatus(next ? "signedIn" : "signedOut");
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  const getAccessToken = useCallback(async () => {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, [supabase]);

  const sendMagicLink = useCallback(
    async (email: string): Promise<MagicLinkResult> => {
      if (!supabase) return "failed";
      try {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: {
            emailRedirectTo: window.location.origin,
            // People join through company invitations; sign-in never creates accounts.
            shouldCreateUser: false,
          },
        });
        if (!error) return "sent";
        // Log the error code only — never the email address.
        console.warn("Magic link request failed", error.code ?? error.status);
        return isTransient(error) ? "failed" : "sent";
      } catch {
        return "failed";
      }
    },
    [supabase],
  );

  const signOut = useCallback(async () => {
    clearSelectedCompanyId();
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    // A global sign-out fails offline; still end the session on this device.
    if (error) await supabase.auth.signOut({ scope: "local" });
  }, [supabase]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: session ? { id: session.user.id, email: session.user.email ?? null } : null,
      getAccessToken,
      sendMagicLink,
      signOut,
    }),
    [status, session, getAccessToken, sendMagicLink, signOut],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}
