import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ErrorCode, type InvitationPreview } from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { MagicLinkForm } from "../components/MagicLinkForm";
import { Notice } from "../components/Notice";
import { ApiError, acceptInvitation, fetchInvitationPreview } from "../lib/api";
import { setSelectedCompanyId } from "../lib/companySelection";
import { landingPathFor } from "../lib/landing";
import { ROLE_LABEL } from "../lib/roles";
import { acceptInvitationPath } from "../lib/safeRedirect";

/**
 * /accept-invitation?invitationId=… (docs/api.md "Invitations").
 * The page only ever sends the invitation id. Which company and which role come from the invitation on the
 * server, and only the person whose confirmed email it was sent to can see or accept it.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type View =
  | { kind: "loading" }
  | { kind: "ready"; preview: InvitationPreview; acceptError?: unknown; accepting?: boolean }
  | { kind: "error"; error: unknown };

const primary =
  "inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white transition-colors hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none sm:w-auto";
const secondary =
  "inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 font-medium text-slate-900 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none sm:w-auto";

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat("en-ZA", { dateStyle: "long", timeZone: "Africa/Johannesburg" }).format(
    new Date(iso),
  );

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md py-6 sm:py-12">
      <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">{children}</div>
    </div>
  );
}

/** Focusable page heading: focus moves to it when the state changes, for keyboard and screen-reader users. */
function Heading({ children, focusKey }: { children: ReactNode; focusKey: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [focusKey]);
  return (
    <h1
      ref={ref}
      tabIndex={-1}
      className="text-xl font-semibold text-balance focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
    >
      {children}
    </h1>
  );
}

function errorCopy(error: unknown): {
  title: string;
  body: string;
  kind: "mismatch" | "session" | "retry" | "final";
} {
  if (error instanceof ApiError) {
    switch (error.code) {
      case ErrorCode.FORBIDDEN:
        return {
          kind: "mismatch",
          title: "This invitation is for a different email address",
          body: "Sign out, then open the invitation link again and sign in with the address it was sent to. If you’ve only just signed up, confirm your email address first.",
        };
      case ErrorCode.RESOURCE_NOT_FOUND:
        return {
          kind: "final",
          title: "We couldn’t find this invitation",
          body: "The link may be incomplete, or the invitation may have been withdrawn. Ask your company admin to send you a new one.",
        };
      case ErrorCode.UNAUTHENTICATED:
        return { kind: "session", title: "Your session has ended", body: "Sign in again to continue." };
      case ErrorCode.RATE_LIMITED:
        return {
          kind: "retry",
          title: "Too many attempts",
          body: "Please wait a few minutes and try again.",
        };
      default:
        return {
          kind: "retry",
          title: "Something went wrong",
          body: error.requestId
            ? `Please try again. If it keeps happening, quote reference ${error.requestId}.`
            : "Please try again in a moment.",
        };
    }
  }
  return {
    kind: "retry",
    title: "We couldn’t reach the server",
    body: "Check your connection and try again.",
  };
}

export function AcceptInvitationPage() {
  const { status, user, getAccessToken, signOut } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const rawId = params.get("invitationId") ?? "";
  const invitationId = UUID.test(rawId) ? rawId.toLowerCase() : null;
  const [view, setView] = useState<View>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  const token = useCallback(async () => {
    const t = await getAccessToken();
    if (!t) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
    return t;
  }, [getAccessToken]);

  useEffect(() => {
    if (status !== "signedIn" || !invitationId) return;
    const controller = new AbortController();
    token()
      .then((accessToken) => fetchInvitationPreview(invitationId, { accessToken, signal: controller.signal }))
      .then((preview) => {
        if (!controller.signal.aborted) setView({ kind: "ready", preview });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setView({ kind: "error", error });
      });
    return () => controller.abort();
  }, [status, invitationId, token, reloadKey]);

  const reload = () => {
    setView({ kind: "loading" });
    setReloadKey((k) => k + 1);
  };

  const goToWorkspace = (preview: InvitationPreview, companyId: string, outcome: string) => {
    setSelectedCompanyId(companyId);
    const role = ROLE_LABEL[preview.role];
    const flash =
      outcome === "already_member" || outcome === "already_accepted"
        ? { title: `You’re a member of ${preview.companyName}`, body: "Your existing access hasn’t changed." }
        : { title: `Welcome to ${preview.companyName}`, body: `You’ve joined as ${role}.` };
    navigate(landingPathFor(preview.role), { replace: true, state: { flash } });
  };

  async function handleAccept(preview: InvitationPreview) {
    setView({ kind: "ready", preview, accepting: true });
    try {
      const res = await acceptInvitation(preview.invitationId, { accessToken: await token() });
      goToWorkspace(preview, res.companyId, res.outcome);
    } catch (error) {
      // The invitation changed since it was shown (expired, revoked, used): show its current state.
      if (error instanceof ApiError && error.code === ErrorCode.RESOURCE_NOT_FOUND) {
        reload();
        return;
      }
      setView({ kind: "ready", preview, acceptError: error });
    }
  }

  // ── Not a usable link ──
  if (!invitationId) {
    return (
      <Card>
        <Heading focusKey="bad-link">This invitation link isn’t complete</Heading>
        <p className="text-pretty text-slate-600">
          Open the link straight from your invitation email. If it still doesn’t work, ask your company admin
          to send a new invitation.
        </p>
      </Card>
    );
  }

  // ── Session states ──
  if (status === "loading") {
    return (
      <p role="status" className="py-12 text-center text-slate-600">
        Checking your session…
      </p>
    );
  }
  if (status !== "signedIn") {
    return (
      <Card>
        <MagicLinkForm
          title="You’ve been invited"
          description="Sign in with the email address your invitation was sent to. We’ll email you a secure link — no password needed."
          nextPath={acceptInvitationPath(invitationId)}
        />
      </Card>
    );
  }

  if (view.kind === "loading") {
    return (
      <p role="status" className="py-12 text-center text-slate-600">
        Loading your invitation…
      </p>
    );
  }

  const signedInAs = user?.email ? (
    <p className="text-sm text-slate-600">
      Signed in as <span className="font-medium break-all text-slate-900">{user.email}</span>
    </p>
  ) : null;

  if (view.kind === "error") {
    const copy = errorCopy(view.error);
    return (
      <Card>
        <Heading focusKey={`error-${copy.title}`}>{copy.title}</Heading>
        <p className="text-pretty text-slate-600">{copy.body}</p>
        {signedInAs}
        <div className="flex flex-col gap-3 sm:flex-row">
          {copy.kind === "retry" ? (
            <button type="button" className={primary} onClick={reload}>
              Try again
            </button>
          ) : null}
          {copy.kind === "mismatch" || copy.kind === "session" ? (
            <button type="button" className={primary} onClick={() => void signOut()}>
              {copy.kind === "session" ? "Sign in again" : "Sign out"}
            </button>
          ) : null}
        </div>
      </Card>
    );
  }

  // ── The invitation ──
  const { preview } = view;
  const company = preview.companyName;
  const role = ROLE_LABEL[preview.role];

  if (preview.status === "accepted") {
    return (
      <Card>
        <Heading focusKey="accepted">
          {preview.acceptedByMe
            ? `You’ve already joined ${company}`
            : "This invitation has already been used"}
        </Heading>
        <p className="text-pretty text-slate-600">
          {preview.acceptedByMe
            ? `You accepted this invitation earlier and you’re a member as ${role}.`
            : "Each invitation link works once. If you still need access, ask your company admin to invite you again."}
        </p>
        {preview.acceptedByMe ? (
          <button type="button" className={primary} onClick={() => void handleAccept(preview)}>
            Go to your workspace
          </button>
        ) : null}
      </Card>
    );
  }

  if (preview.status !== "pending") {
    const closed = {
      expired: {
        title: "This invitation has expired",
        body: `It expired on ${formatDate(preview.expiresAt)}. Ask ${company}’s admin to send you a new one.`,
      },
      revoked: {
        title: "This invitation was withdrawn",
        body: `${company} cancelled this invitation. If you think that’s a mistake, contact your company admin.`,
      },
      unavailable: {
        title: `${company} isn’t accepting new members right now`,
        body: "This company’s workspace is paused. Contact your company admin or OwenTech support.",
      },
    }[preview.status];
    return (
      <Card>
        <Heading focusKey={preview.status}>{closed.title}</Heading>
        <p className="text-pretty text-slate-600">{closed.body}</p>
        {signedInAs}
      </Card>
    );
  }

  const acceptCopy = view.acceptError ? errorCopy(view.acceptError) : null;

  return (
    <Card>
      <div className="space-y-1.5">
        <Heading focusKey="pending">Join {company}</Heading>
        <p className="text-pretty text-slate-600">
          You’ve been invited to join <span className="font-medium text-slate-900">{company}</span> on
          OwenTech HR Intelligence.
        </p>
      </div>

      <dl className="grid gap-3 rounded-lg bg-slate-50 p-4 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-sm text-slate-500">Company</dt>
          <dd className="font-medium break-words text-slate-900">{company}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-sm text-slate-500">Your role</dt>
          <dd className="font-medium text-slate-900">{role}</dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-sm text-slate-500">Invitation expires</dt>
          <dd className="font-medium text-slate-900">{formatDate(preview.expiresAt)}</dd>
        </div>
      </dl>

      {preview.alreadyMember ? (
        <Notice tone="info" title={`You’re already a member of ${company}`} assertive={false}>
          Accepting won’t change your current role.
        </Notice>
      ) : null}

      {acceptCopy ? (
        <Notice tone="error" title={acceptCopy.title}>
          {acceptCopy.body}
        </Notice>
      ) : null}

      {signedInAs}

      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          className={primary}
          disabled={view.accepting}
          onClick={() => void handleAccept(preview)}
        >
          {view.accepting ? "Joining…" : "Accept invitation"}
        </button>
        <button type="button" className={secondary} disabled={view.accepting} onClick={() => void signOut()}>
          Not you? Sign out
        </button>
      </div>
    </Card>
  );
}
