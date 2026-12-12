import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { EMAIL_LINK_TYPES, useAuth, type EmailLinkType, type VerifyLinkResult } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { safeNextPath } from "../lib/safeRedirect";

/**
 * Landing page for every emailed link (invitations and magic links), see docs/api.md "Supabase setup".
 * The email template links here with `token_hash` and `type`; we exchange them for a session ONCE, then
 * continue to `next` (same-site paths only). Links in the older `?code=` format are exchanged by the
 * Supabase client itself, so a signed-in visitor without a token simply continues.
 */

// One verification per token, even if React mounts this page twice (StrictMode) or the user double-clicks.
const inFlight = new Map<string, Promise<VerifyLinkResult>>();

function isLinkType(v: string | null): v is EmailLinkType {
  return v !== null && (EMAIL_LINK_TYPES as readonly string[]).includes(v);
}

const linkClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:outline-none";

export function AuthConfirmPage() {
  const { status, verifyEmailLink } = useAuth();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  // Supabase reports expired/used links as error params (query or #hash).
  const hash = new URLSearchParams(typeof window === "undefined" ? "" : window.location.hash.slice(1));
  const linkError =
    params.get("error_code") ?? params.get("error") ?? hash.get("error_code") ?? hash.get("error");

  const [result, setResult] = useState<VerifyLinkResult | "pending" | null>(tokenHash ? "pending" : null);
  const [attempt, setAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Only invite and magic-link emails are handled here; anything else is treated as an invalid link.
  const badType = !!tokenHash && !isLinkType(type);

  useEffect(() => {
    if (!tokenHash || !isLinkType(type)) return;
    let cancelled = false;
    const key = `${type}:${tokenHash}:${attempt}`;
    let p = inFlight.get(key);
    if (!p) {
      p = verifyEmailLink(tokenHash, type);
      inFlight.set(key, p);
    }
    p.then((r) => {
      if (!cancelled) setResult(r);
    });
    return () => {
      cancelled = true;
    };
  }, [tokenHash, type, attempt, verifyEmailLink]);

  const failed =
    status === "unconfigured" ||
    badType ||
    result === "invalid" ||
    result === "failed" ||
    (!tokenHash && (!!linkError || status === "signedOut"));
  useEffect(() => {
    if (failed) headingRef.current?.focus();
  }, [failed]);

  // Success (or an already signed-in visitor): continue once the session is in place.
  if (status === "signedIn" && (result === "ok" || result === null) && !linkError) {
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

  return (
    <div className="mx-auto w-full max-w-md py-6 sm:py-12">
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold text-balance focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
        >
          {transient ? "We couldn’t confirm your link" : "This link has expired or was already used"}
        </h1>
        <Notice
          tone={transient ? "warning" : "error"}
          title={transient ? "Connection problem" : "Link not valid"}
        >
          {transient
            ? "Check your connection and try again."
            : "Email links work once and expire after a while. Request a fresh link to continue."}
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
