import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { EMAIL_LINK_TYPES, useAuth, type EmailLinkType, type VerifyLinkResult } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { safeNextPath } from "../lib/safeRedirect";

/**
 * Landing page for every emailed link (invitations and magic links), see docs/api.md "Supabase setup".
 * Three link formats arrive here, then we continue to `next` (same-site paths only):
 *   1. `?token_hash=…&type=…` (custom email templates): exchanged with verifyOtp, once.
 *   2. `#access_token=…&refresh_token=…&type=invite|magiclink` (Supabase's DEFAULT templates): checked with
 *      Supabase via setSession, and removed from the address bar immediately. Ignored when someone is
 *      already signed in, so a link can never swap the account you are using.
 *   3. `?code=…` (browser magic links, PKCE): exchanged by the Supabase client itself.
 */

// One verification per link, even if React mounts this page twice (StrictMode) or the user double-clicks.
const inFlight = new Map<string, Promise<VerifyLinkResult>>();

const HASH_LINK_TYPES = ["invite", "magiclink", "signup", "email"];

function isLinkType(v: string | null): v is EmailLinkType {
  return v !== null && (EMAIL_LINK_TYPES as readonly string[]).includes(v);
}

interface HashLink {
  accessToken: string;
  refreshToken: string;
  error: string | null;
}

/** Reads what Supabase put after `#` in the link (only on first render; the hash is then removed). */
function readHash(): HashLink | null {
  if (typeof window === "undefined" || window.location.hash.length < 2) return null;
  const h = new URLSearchParams(window.location.hash.slice(1));
  const error = h.get("error_code") ?? h.get("error");
  if (error) return { accessToken: "", refreshToken: "", error };
  const accessToken = h.get("access_token") ?? "";
  const refreshToken = h.get("refresh_token") ?? "";
  if (accessToken && refreshToken && HASH_LINK_TYPES.includes(h.get("type") ?? "")) {
    return { accessToken, refreshToken, error: null };
  }
  return null;
}

const linkClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:outline-none";

export function AuthConfirmPage() {
  const { status, verifyEmailLink, adoptLinkSession } = useAuth();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  const [hashLink] = useState(readHash);
  const linkError = params.get("error_code") ?? params.get("error") ?? hashLink?.error ?? null;
  const hashTokens = hashLink && !hashLink.error ? hashLink : null;

  const [result, setResult] = useState<VerifyLinkResult | "pending" | null>(
    tokenHash || hashTokens ? "pending" : null,
  );
  const [attempt, setAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Tokens must not stay in the address bar or the browser history.
  useEffect(() => {
    if (hashLink) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
    }
  }, [hashLink]);

  // Only invite and magic-link emails are handled here; anything else is treated as an invalid link.
  const badType = !!tokenHash && !isLinkType(type);

  useEffect(() => {
    let p: Promise<VerifyLinkResult> | undefined;
    if (tokenHash && isLinkType(type)) {
      const key = `otp:${type}:${tokenHash}:${attempt}`;
      p = inFlight.get(key) ?? verifyEmailLink(tokenHash, type);
      inFlight.set(key, p);
    } else if (hashTokens && status === "signedOut") {
      const key = `session:${hashTokens.refreshToken}:${attempt}`;
      p = inFlight.get(key) ?? adoptLinkSession(hashTokens.accessToken, hashTokens.refreshToken);
      inFlight.set(key, p);
    }
    if (!p) return;
    let cancelled = false;
    p.then((r) => {
      if (!cancelled) setResult(r);
    });
    return () => {
      cancelled = true;
    };
  }, [tokenHash, type, hashTokens, status, attempt, verifyEmailLink, adoptLinkSession]);

  const hasLink = !!tokenHash || !!hashTokens;
  const failed =
    status === "unconfigured" ||
    badType ||
    !!linkError ||
    result === "invalid" ||
    result === "failed" ||
    (!hasLink && status === "signedOut");
  useEffect(() => {
    if (failed) headingRef.current?.focus();
  }, [failed]);

  // Signed in by this link, or already signed in (then a #hash link is ignored): continue.
  const done = result === "ok" || result === null || (!!hashTokens && result === "pending");
  if (status === "signedIn" && !failed && done) {
    return <Navigate to={next} replace />;
  }

  if (!failed) {
    return (
      <p role="status" className="py-12 text-center text-slate-600">
        Confirming your link…
      </p>
    );
  }

  // An expired invitation link can be replaced by signing in from the invitation page itself.
  const retryPath = next.startsWith("/accept-invitation") ? next : "/sign-in";
  const transient = result === "failed";
  // A `?code=` link the Supabase client could not exchange: usually opened in another browser or app (the
  // code only works where the link was requested), or a link that was already used.
  const codeNotExchanged =
    !transient && !linkError && !tokenHash && !hashTokens && !!params.get("code") && status === "signedOut";

  const heading = transient
    ? "We couldn’t confirm your link"
    : codeNotExchanged
      ? "Open the link in the browser you used to sign in"
      : "This link has expired or was already used";
  const message = transient
    ? "Check your connection and try again."
    : codeNotExchanged
      ? "For security, a sign-in link works once, and only in the browser where you asked for it. Request a new link here, then open the email in this same browser and click the newest link."
      : "Email links work once and expire after a while. Request a fresh link to continue.";

  return (
    <div className="mx-auto w-full max-w-md py-6 sm:py-12">
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold text-balance focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
        >
          {heading}
        </h1>
        <Notice
          tone={transient ? "warning" : "error"}
          title={transient ? "Connection problem" : "Link not valid"}
        >
          {message}
        </Notice>
        {transient ? (
          <button
            type="button"
            className={linkClass}
            onClick={() => {
              setResult("pending");
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        ) : (
          <Link to={retryPath} replace className={linkClass}>
            Get a new sign-in link
          </Link>
        )}
      </div>
    </div>
  );
}
