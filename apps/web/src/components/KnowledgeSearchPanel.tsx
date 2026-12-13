import { useId, useRef, useState, type FormEvent } from "react";
import {
  DOCUMENT_CATEGORY_LABELS,
  ErrorCode,
  KNOWLEDGE_SEARCH_QUERY_MAX,
  type KnowledgeSearchResponse,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { ApiError, searchKnowledge } from "../lib/api";
import { Notice } from "./Notice";
import { primaryButton } from "./buttons";

const inputClass =
  "block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none aria-invalid:border-red-400";

type State =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "error"; message: string }
  | { kind: "done"; query: string; data: KnowledgeSearchResponse };

export function searchErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case ErrorCode.UNAUTHENTICATED:
        return "Your session has ended. Sign in again and retry.";
      case ErrorCode.RATE_LIMITED:
        return "Your company has run a lot of test searches this hour. Please wait a while and try again.";
      case ErrorCode.SERVICE_UNAVAILABLE:
        return "Search is temporarily unavailable. Try again in a minute.";
      case ErrorCode.VALIDATION_FAILED:
        return `Type a question between 2 and ${KNOWLEDGE_SEARCH_QUERY_MAX} characters.`;
      default:
        return err.requestId
          ? `Something went wrong. Try again; if it keeps happening, quote reference ${err.requestId}.`
          : "Something went wrong. Try again.";
    }
  }
  return "Something went wrong. Check your connection and try again.";
}

/** "Page 3 · Annual leave", or whichever of the two is known. */
function whereLabel(pageNumber: number | null, sectionTitle: string | null): string {
  return [pageNumber ? `Page ${pageNumber}` : null, sectionTitle].filter(Boolean).join(" · ");
}

/**
 * Admin "Test search" (M4): ask a question the way an employee would and see which passages of the company's
 * documents in use match it — the evidence the assistant will answer from. Nothing relevant enough means the
 * assistant would say it doesn't know and point the employee to HR.
 */
export function KnowledgeSearchPanel() {
  const { getAccessToken } = useAuth();
  const inputId = useId();
  const hintId = useId();
  const headingId = useId();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const [invalid, setInvalid] = useState(false);
  const controller = useRef<AbortController | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2) {
      setInvalid(true);
      setState({ kind: "error", message: "Type a question to search for." });
      return;
    }
    setInvalid(false);
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setState({ kind: "searching" });
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      const data = await searchKnowledge({ query: q }, { accessToken, signal: ac.signal });
      if (!ac.signal.aborted) setState({ kind: "done", query: q, data });
    } catch (err) {
      if (!ac.signal.aborted) setState({ kind: "error", message: searchErrorMessage(err) });
    }
  }

  const busy = state.kind === "searching";

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          Test search
        </h2>
        <p id={hintId} className="max-w-2xl text-sm text-pretty text-slate-600">
          Ask a question the way an employee would. You’ll see the passages from your documents in use that
          the assistant would answer from. Questions aren’t saved.
        </p>
      </div>

      <form
        noValidate
        onSubmit={(e) => void onSubmit(e)}
        className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
        aria-busy={busy}
      >
        <div className="flex-1">
          <label htmlFor={inputId} className="text-sm font-medium text-slate-900">
            Question
          </label>
          <input
            id={inputId}
            type="search"
            value={query}
            maxLength={KNOWLEDGE_SEARCH_QUERY_MAX}
            onChange={(e) => {
              setQuery(e.target.value);
              if (invalid) setInvalid(false);
            }}
            placeholder="e.g. How many days of annual leave do I get?"
            aria-describedby={hintId}
            aria-invalid={invalid || undefined}
            className={`mt-1 ${inputClass}`}
            autoComplete="off"
          />
        </div>
        <button type="submit" disabled={busy} className={primaryButton}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>

      <div aria-live="polite" className="mt-4">
        {state.kind === "searching" ? (
          <p role="status" className="text-sm text-slate-600">
            Searching your documents…
          </p>
        ) : null}
        {state.kind === "error" ? (
          <Notice tone="error" title="Search didn’t work">
            {state.message}
          </Notice>
        ) : null}
        {state.kind === "done" && state.data.results.length === 0 ? (
          <Notice tone="info" title="Nothing relevant enough">
            None of your documents in use clearly covers this. The assistant would say it doesn’t know and
            suggest contacting HR. If employees will ask this, consider adding it to a policy.
          </Notice>
        ) : null}
        {state.kind === "done" && state.data.results.length > 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              {state.data.results.length === 1
                ? "1 matching passage"
                : `${state.data.results.length} matching passages`}
              , best first.
            </p>
            <ol className="space-y-3">
              {state.data.results.map((r) => {
                const where = whereLabel(r.pageNumber, r.sectionTitle);
                return (
                  <li key={r.chunkId} className="rounded-xl border border-slate-200 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900">
                          {r.documentTitle}
                          <span className="font-normal text-slate-500"> · v{r.version}</span>
                        </p>
                        <p className="text-xs text-slate-500">
                          {DOCUMENT_CATEGORY_LABELS[r.category]}
                          {where ? ` · ${where}` : ""}
                        </p>
                      </div>
                      <span
                        className="shrink-0 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-900 tabular-nums"
                        title={`Passages need at least ${state.data.threshold.toFixed(2)} to be used`}
                      >
                        Match {r.similarity.toFixed(2)}
                      </span>
                    </div>
                    <blockquote className="mt-3 border-l-2 border-slate-200 pl-3 text-sm text-pretty whitespace-pre-line text-slate-700">
                      {r.snippet}
                    </blockquote>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : null}
      </div>
    </section>
  );
}
