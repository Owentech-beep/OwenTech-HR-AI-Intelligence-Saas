import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { ErrorCode, type ListDocumentsResponse } from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { DocumentRow } from "../components/DocumentRow";
import { DocumentUploadForm } from "../components/DocumentUploadForm";
import { KnowledgeSearchPanel } from "../components/KnowledgeSearchPanel";
import { Notice } from "../components/Notice";
import { StatCard } from "../components/StatCard";
import { primaryButton, secondaryButton } from "../components/buttons";
import { ApiError, listDocuments } from "../lib/api";
import { groupDocuments, isInProgress, summarise } from "../lib/knowledge";

/** How often to re-check while a document is queued or processing. */
export const DOCUMENTS_POLL_MS = 4000;

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; data: ListDocumentsResponse; refreshFailed: boolean };

interface ErrorCopy {
  title: string;
  body: string;
  action?: "signIn" | "account" | "retry";
}

function errorCopy(error: unknown): ErrorCopy {
  if (error instanceof ApiError) {
    switch (error.code) {
      case ErrorCode.UNAUTHENTICATED:
        return {
          title: "Your session has ended",
          body: "Please sign in again to continue.",
          action: "signIn",
        };
      case ErrorCode.FORBIDDEN:
        return {
          title: "Only company admins and HR managers can manage documents",
          body: "If you need to add or change a policy, ask your HR team or company admin.",
        };
      case ErrorCode.COMPANY_SELECTION_REQUIRED:
      case ErrorCode.TENANT_MISMATCH:
        return {
          title: "Choose a company first",
          body: "You belong to more than one company. Pick the one you’re working in on your account page.",
          action: "account",
        };
      case ErrorCode.NO_ACTIVE_MEMBERSHIP:
        return {
          title: "You haven’t been added to a company yet",
          body: "Ask your company admin to invite you.",
          action: "account",
        };
      case ErrorCode.COMPANY_SUSPENDED:
        return {
          title: "This company’s workspace is paused",
          body: "Contact your company admin or OwenTech support.",
        };
      case ErrorCode.RATE_LIMITED:
        return { title: "Too many requests", body: "Please wait a minute and try again.", action: "retry" };
      case ErrorCode.QUOTA_EXCEEDED:
        return {
          title: "Usage limit reached",
          body: "Your company has reached its plan limit. Your company admin can help.",
        };
      default:
        return {
          title: "We couldn’t load your documents",
          body: error.requestId
            ? `Please try again. If it keeps happening, quote reference ${error.requestId}.`
            : "Please try again in a moment.",
          action: "retry",
        };
    }
  }
  return {
    title: "We couldn’t load your documents",
    body: "Check your connection and try again.",
    action: "retry",
  };
}

/**
 * Knowledge base (M3, test search M4): company admins and HR managers upload PDF/DOCX policies, follow their processing and
 * replace or archive them. Who may do this is decided by the API (knowledge.read / knowledge.manage); this
 * page only shows what the API returns, including a 403 as a "not available for your role" state.
 */
export function DocumentsPage() {
  const { getAccessToken, signOut } = useAuth();
  const archivedId = useId();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      return listDocuments({ accessToken, signal, includeArchived });
    }

    load()
      .then((data) => {
        if (!signal.aborted) setState({ kind: "ready", data, refreshFailed: false });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        // A failed background refresh keeps the list on screen; only a failed first load replaces it.
        setState((prev) =>
          prev.kind === "ready" ? { ...prev, refreshFailed: true } : { kind: "error", error },
        );
      });

    return () => controller.abort();
  }, [getAccessToken, reloadKey, includeArchived]);

  const groups = useMemo(() => (state.kind === "ready" ? groupDocuments(state.data.documents) : []), [state]);
  const polling = groups.some((g) => g.versions.some((v) => isInProgress(v.status)));
  const readyData = state.kind === "ready" ? state.data : null;

  // While anything is queued or processing, check again shortly (each finished load schedules the next one).
  useEffect(() => {
    if (!polling || !readyData) return;
    const timer = window.setTimeout(() => setReloadKey((k) => k + 1), DOCUMENTS_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [polling, readyData]);

  const reload = () => setReloadKey((k) => k + 1);

  function changed(message: string) {
    setFlash(message);
    reload();
  }

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Knowledge base</h1>
        <p className="max-w-xl text-sm text-pretty text-slate-600">
          The HR policies your assistant answers from. Documents stay private to your company.
        </p>
      </div>
      {state.kind === "ready" && !formOpen ? (
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            setFlash(null);
            setFormOpen(true);
          }}
        >
          Upload document
        </button>
      ) : null}
    </div>
  );

  if (state.kind === "loading") {
    return (
      <div className="space-y-6">
        {header}
        <p role="status" className="py-12 text-center text-slate-600">
          Loading documents…
        </p>
      </div>
    );
  }

  if (state.kind === "error") {
    const copy = errorCopy(state.error);
    return (
      <div className="space-y-4">
        {header}
        <Notice
          tone={copy.action === "retry" || copy.action === "signIn" ? "error" : "info"}
          title={copy.title}
        >
          {copy.body}
        </Notice>
        {copy.action === "signIn" ? (
          <button type="button" className={secondaryButton} onClick={() => void signOut()}>
            Sign in again
          </button>
        ) : null}
        {copy.action === "account" ? (
          <Link to="/me" className={secondaryButton}>
            Go to my account
          </Link>
        ) : null}
        {copy.action === "retry" ? (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => {
              setState({ kind: "loading" });
              reload();
            }}
          >
            Try again
          </button>
        ) : null}
      </div>
    );
  }

  const summary = summarise(groups);
  const noDocuments = groups.length === 0;

  return (
    <div className="space-y-6">
      {header}

      {flash ? (
        <Notice tone="success" title="Done" assertive={false}>
          {flash}
        </Notice>
      ) : null}
      {state.refreshFailed ? (
        <Notice tone="warning" title="Statuses may be out of date" assertive={false}>
          We couldn’t refresh the list just now.{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={reload}>
            Refresh
          </button>
        </Notice>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          tone="dark"
          label="In use"
          value={summary.live}
          hint="Documents the assistant can answer from"
        />
        <StatCard
          label="Processing"
          value={summary.inProgress}
          hint="Being checked and split into sections"
        />
        <StatCard
          tone={summary.needsAttention > 0 ? "alert" : "light"}
          label="Needs attention"
          value={summary.needsAttention}
          hint="Couldn’t be processed — see the reason below"
        />
        <StatCard
          label="Sections"
          value={summary.sections}
          hint="Searchable passages from documents in use"
        />
      </dl>

      {formOpen ? (
        <section
          aria-labelledby="upload-heading"
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6"
        >
          <h2 id="upload-heading" className="mb-4 text-lg font-semibold tracking-tight">
            Upload a document
          </h2>
          <DocumentUploadForm
            onUploaded={(doc) => {
              setFormOpen(false);
              changed(`“${doc.title}” is uploaded and being processed. This usually takes under a minute.`);
            }}
            onCancel={() => setFormOpen(false)}
          />
        </section>
      ) : null}

      <section aria-labelledby="documents-heading" className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
          <h2 id="documents-heading" className="font-semibold tracking-tight">
            Documents
          </h2>
          <div className="flex items-center gap-2">
            <input
              id={archivedId}
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => {
                setIncludeArchived(e.target.checked);
                setState({ kind: "loading" });
              }}
              className="size-4 rounded border-slate-300 text-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600"
            />
            <label htmlFor={archivedId} className="text-sm text-slate-700">
              Show archived
            </label>
          </div>
        </div>

        {noDocuments ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <p className="font-medium text-slate-900">
              {includeArchived ? "No documents yet" : "No documents in use yet"}
            </p>
            <p className="max-w-md text-sm text-pretty text-slate-600">
              Upload your employee handbook, leave policy or other HR policies as PDF or Word files. Each one
              is checked and split into sections the HR assistant can cite.
            </p>
            {!formOpen ? (
              <button type="button" className={primaryButton} onClick={() => setFormOpen(true)}>
                Upload your first document
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {groups.map((g) => (
              <DocumentRow key={g.groupId} group={g} onChanged={changed} />
            ))}
          </ul>
        )}
      </section>

      {polling ? (
        <p className="text-center text-xs text-slate-500">
          Statuses update automatically while documents are processing.
        </p>
      ) : null}

      {/* M4: only useful once something is in use (search covers active documents only). */}
      {summary.live > 0 ? <KnowledgeSearchPanel /> : null}
    </div>
  );
}
