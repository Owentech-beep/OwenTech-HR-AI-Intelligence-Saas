import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { BLOCKED_COMPANY_STATUSES, ErrorCode, type CompanyStatus, type MeResponse } from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { CompanySwitcher } from "../components/CompanySwitcher";
import { Notice } from "../components/Notice";
import { ApiError, fetchMe } from "../lib/api";
import { clearSelectedCompanyId, getSelectedCompanyId, setSelectedCompanyId } from "../lib/companySelection";
import { readFlash } from "../lib/landing";
import { ROLE_LABEL } from "../lib/roles";

type LoadState = { kind: "loading" } | { kind: "error"; error: unknown } | { kind: "ready"; me: MeResponse };

const STATUS_STYLE: Record<CompanyStatus, { label: string; className: string }> = {
  trial: { label: "Trial", className: "bg-brand-50 text-brand-700" },
  active: { label: "Active", className: "bg-emerald-50 text-emerald-800" },
  suspended: { label: "Suspended", className: "bg-amber-100 text-amber-900" },
  cancelled: { label: "Cancelled", className: "bg-red-50 text-red-800" },
};

const buttonClass =
  "min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none";

function errorCopy(error: unknown): { title: string; body: string; signInAgain?: boolean } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case ErrorCode.UNAUTHENTICATED:
        return {
          title: "Your session has ended",
          body: "Please sign in again to continue.",
          signInAgain: true,
        };
      case ErrorCode.FORBIDDEN:
      case ErrorCode.TENANT_MISMATCH:
        return {
          title: "You don’t have access to this",
          body: "If you think this is wrong, contact your company admin.",
        };
      case ErrorCode.RATE_LIMITED:
        return { title: "Too many requests", body: "Please wait a minute and try again." };
      case ErrorCode.QUOTA_EXCEEDED:
        return {
          title: "Usage limit reached",
          body: "Your company has reached its plan limit. Your company admin can help.",
        };
      default:
        return {
          title: "We couldn’t load your account",
          body: error.requestId
            ? `Please try again. If it keeps happening, quote reference ${error.requestId}.`
            : "Please try again in a moment.",
        };
    }
  }
  return { title: "We couldn’t load your account", body: "Check your connection and try again." };
}

export function MePage() {
  const { getAccessToken, signOut } = useAuth();
  const flash = readFlash(useLocation().state);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedCompanyId, setSelected] = useState<string | null>(() => getSelectedCompanyId());

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load(): Promise<MeResponse> {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      try {
        return await fetchMe({ accessToken, signal });
      } catch (err) {
        // A stale saved company (e.g. the user was removed from it) is rejected by the API. Forget it and retry once.
        if (err instanceof ApiError && err.code === ErrorCode.TENANT_MISMATCH && getSelectedCompanyId()) {
          clearSelectedCompanyId();
          return fetchMe({ accessToken, companyId: null, signal });
        }
        throw err;
      }
    }

    load()
      .then((me) => {
        if (signal.aborted) return;
        const saved = getSelectedCompanyId();
        if (saved && !me.memberships.some((m) => m.company.id === saved)) clearSelectedCompanyId();
        setSelected(getSelectedCompanyId());
        setState({ kind: "ready", me });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState({ kind: "error", error });
      });

    return () => controller.abort();
  }, [getAccessToken, reloadKey]);

  if (state.kind === "loading") {
    return (
      <p role="status" className="py-12 text-center text-slate-600">
        Loading your account…
      </p>
    );
  }

  if (state.kind === "error") {
    const copy = errorCopy(state.error);
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
        <Notice tone="error" title={copy.title}>
          {copy.body}
        </Notice>
        {copy.signInAgain ? (
          <button type="button" className={buttonClass} onClick={() => void signOut()}>
            Sign in again
          </button>
        ) : (
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setState({ kind: "loading" });
              setReloadKey((k) => k + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    );
  }

  const { me } = state;
  const { memberships } = me;
  const activeCompanyId =
    memberships.find((m) => m.company.id === selectedCompanyId)?.company.id ??
    (memberships.length === 1 ? (memberships[0]?.company.id ?? null) : null);
  const blocked = memberships.filter((m) => BLOCKED_COMPANY_STATUSES.includes(m.company.status));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>

      {flash ? (
        <Notice tone="success" title={flash.title}>
          {flash.body}
        </Notice>
      ) : null}

      <section
        aria-labelledby="profile-heading"
        className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6"
      >
        <h2 id="profile-heading" className="text-sm font-medium tracking-wide text-slate-500 uppercase">
          Profile
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-sm text-slate-500">Name</dt>
            <dd className="font-medium break-words text-slate-900">{me.user.fullName ?? "Not set"}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-sm text-slate-500">Email</dt>
            <dd className="font-medium break-all text-slate-900">{me.user.email}</dd>
          </div>
        </dl>
        {me.isPlatformAdmin ? (
          <p className="mt-3 inline-flex rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700">
            OwenTech platform admin
          </p>
        ) : null}
      </section>

      {blocked.map((m) => (
        <Notice
          key={m.membershipId}
          tone="warning"
          title={`${m.company.name} is ${STATUS_STYLE[m.company.status].label.toLowerCase()}`}
          assertive={false}
        >
          Access to this company’s workspace is paused. Contact your company admin or OwenTech support.
        </Notice>
      ))}

      <section aria-labelledby="companies-heading" className="space-y-3">
        <h2 id="companies-heading" className="text-sm font-medium tracking-wide text-slate-500 uppercase">
          Your companies
        </h2>

        {memberships.length === 0 ? (
          <Notice tone="info" title="You haven’t been added to a company yet" assertive={false}>
            Ask your HR team or company admin to invite you. Once they do, your company will appear here.
          </Notice>
        ) : (
          <>
            {memberships.length > 1 ? (
              <CompanySwitcher
                memberships={memberships}
                selectedCompanyId={activeCompanyId}
                onSelect={(companyId) => {
                  setSelectedCompanyId(companyId);
                  setSelected(companyId);
                }}
              />
            ) : null}
            <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
              {memberships.map((m) => {
                const status = STATUS_STYLE[m.company.status];
                const isActive = memberships.length > 1 && m.company.id === activeCompanyId;
                return (
                  <li
                    key={m.membershipId}
                    aria-current={isActive || undefined}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4"
                  >
                    <div className="min-w-0">
                      <p className="font-medium break-words text-slate-900">
                        {m.company.name}
                        {isActive ? (
                          <span className="ml-2 text-sm font-normal text-brand-700">(active)</span>
                        ) : null}
                      </p>
                      <p className="text-sm text-slate-600">{ROLE_LABEL[m.role]}</p>
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${status.className}`}>
                      {status.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
