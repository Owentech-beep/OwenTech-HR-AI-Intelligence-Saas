import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { Plus } from "lucide-react";
import {
  HR_TRANSITIONS,
  REQUEST_CATEGORIES,
  REQUEST_CATEGORY_LABELS,
  type HrRequestSummary,
  type RequestPerson,
  type RequestStatus,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { Segmented } from "../components/ui/Segmented";
import { primaryButton, rowButton, secondaryButton } from "../components/buttons";
import { RequestCard, STATUS_DOT, statusLabel } from "../components/requests/RequestBits";
import { ApiError } from "../lib/api";
import {
  DEFAULT_FILTERS,
  fetchCompany,
  listAssignees,
  listRequests,
  requestErrorCopy,
  setRequestEmails,
  updateRequest,
  type RequestFilters,
} from "../lib/requests";
import { canShow, useWorkspace } from "../workspace/WorkspaceContext";
import { ErrorCode } from "@owentech/shared";

/** Board columns: every status except closed (closed requests leave the board). */
export const BOARD_STATUSES: RequestStatus[] = [
  "open",
  "triaged",
  "in_progress",
  "waiting_for_employee",
  "resolved",
];

const VIEW_KEY = "owentech.requests.view";
const inputClass =
  "block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none";

type ListState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; items: HrRequestSummary[]; nextCursor: string | null };

function readView(): "list" | "board" {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "board" ? "board" : "list";
  } catch {
    return "list";
  }
}

/**
 * HR requests (M6). Employees see their own requests and raise new ones. Company admins and HR managers get the
 * whole company's queue with filters, as a list or a board (the Fernly Kanban); board cards move through a
 * status menu so it works with a keyboard and on phones. The API decides who sees what.
 */
export function RequestsPage() {
  const { state } = useWorkspace();
  const { getAccessToken } = useAuth();
  const hr = canShow(state, "requests.manage");
  const isAdmin = canShow(state, "company.update");
  const ids = { status: useId(), category: useId(), assignee: useId(), from: useId(), to: useId() };

  const [view, setView] = useState<"list" | "board">(readView);
  const [filters, setFilters] = useState<RequestFilters>(DEFAULT_FILTERS);
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [assignees, setAssignees] = useState<RequestPerson[]>([]);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [emails, setEmails] = useState<boolean | null>(null);
  const ready = state.kind === "ready";

  useEffect(() => {
    if (!ready) return;
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => {
        if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
        return listRequests(hr ? filters : { ...DEFAULT_FILTERS, status: filters.status }, {
          accessToken,
          signal: ac.signal,
        });
      })
      .then((r) => {
        if (!ac.signal.aborted) setList({ kind: "ready", items: r.requests, nextCursor: r.nextCursor });
      })
      .catch((error: unknown) => {
        if (!ac.signal.aborted) setList({ kind: "error", error });
      });
    return () => ac.abort();
  }, [getAccessToken, filters, hr, ready, reload]);

  useEffect(() => {
    if (!hr) return;
    const ac = new AbortController();
    void getAccessToken().then(async (accessToken) => {
      if (!accessToken) return;
      try {
        const people = await listAssignees({ accessToken, signal: ac.signal });
        if (!ac.signal.aborted) setAssignees(people);
      } catch {
        // The assignee filter just shows "Anyone / Me / Unassigned".
      }
      if (!isAdmin) return;
      try {
        const company = await fetchCompany({ accessToken, signal: ac.signal });
        if (!ac.signal.aborted) setEmails(company.hrRequestEmails);
      } catch {
        // The switch stays hidden.
      }
    });
    return () => ac.abort();
  }, [getAccessToken, hr, isAdmin]);

  function changeFilters(next: Partial<RequestFilters>) {
    setList({ kind: "loading" });
    setFilters((f) => ({ ...f, ...next }));
  }

  function changeView(v: "list" | "board") {
    setView(v);
    try {
      window.localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Remembering the view is a convenience only.
    }
  }

  async function loadMore() {
    if (list.kind !== "ready" || !list.nextCursor) return;
    setLoadingMore(true);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) return;
      const r = await listRequests(filters, { accessToken, cursor: list.nextCursor });
      setList((prev) =>
        prev.kind === "ready"
          ? { kind: "ready", items: [...prev.items, ...r.requests], nextCursor: r.nextCursor }
          : prev,
      );
    } catch {
      // Keep what is shown; the button stays for another try.
    } finally {
      setLoadingMore(false);
    }
  }

  async function move(r: HrRequestSummary, to: RequestStatus) {
    setMoveError(null);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) return;
      const updated = await updateRequest(r.id, { status: to }, { accessToken });
      setList((prev) =>
        prev.kind === "ready"
          ? {
              ...prev,
              items:
                updated.status === "closed" && filters.status !== "closed"
                  ? prev.items.filter((x) => x.id !== r.id)
                  : prev.items.map((x) => (x.id === r.id ? updated : x)),
            }
          : prev,
      );
    } catch (err) {
      setMoveError(`#${r.number}: ${requestErrorCopy(err, "We couldn’t move this request.")}`);
    }
  }

  async function toggleEmails() {
    if (emails === null) return;
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) return;
      setEmails((await setRequestEmails(!emails, { accessToken })).hrRequestEmails);
    } catch {
      setMoveError("We couldn’t change the email setting. Try again.");
    }
  }

  const items = list.kind === "ready" ? list.items : [];
  const showBoard = hr && view === "board";

  return (
    <div className="space-y-5">
      <PageHeader
        id="h-requests"
        title={hr ? "HR requests" : "My HR requests"}
        description={
          hr
            ? "Every request raised in your company. Triage, assign and resolve them here."
            : "Ask HR for help when the assistant can’t answer. You can follow each request here."
        }
        actions={
          <Link to="/requests/new" className={primaryButton}>
            <Plus aria-hidden="true" className="size-4" />
            New request
          </Link>
        }
      />

      {!ready ? (
        <p role="status" className="py-12 text-center text-muted-foreground">
          Loading…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            {hr ? (
              <Segmented
                id="requests-view"
                label="View"
                value={view}
                onChange={changeView}
                options={[
                  { id: "list", label: "List" },
                  { id: "board", label: "Board" },
                ]}
              />
            ) : (
              <Segmented
                id="requests-mine"
                label="Show requests"
                value={filters.status === "closed" ? "closed" : "open"}
                onChange={(v) => changeFilters({ status: v === "closed" ? "closed" : "open" })}
                options={[
                  { id: "open", label: "Active" },
                  { id: "closed", label: "Closed" },
                ]}
              />
            )}
            {hr && isAdmin && emails !== null ? (
              <button
                type="button"
                role="switch"
                aria-checked={emails}
                onClick={() => void toggleEmails()}
                className={`${secondaryButton} ml-auto`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${emails ? "bg-brand-600" : "bg-muted"}`}
                >
                  <span
                    className={`size-4 rounded-full bg-card shadow transition-transform ${emails ? "translate-x-4" : ""}`}
                  />
                </span>
                Email notifications
              </button>
            ) : null}
          </div>

          {hr ? (
            <fieldset className="grid gap-3 rounded-[18px] bg-card p-3 shadow-card sm:grid-cols-2 lg:grid-cols-5">
              <legend className="sr-only">Filter requests</legend>
              <div>
                <label htmlFor={ids.status} className="text-xs font-medium text-muted-foreground">
                  Status
                </label>
                <select
                  id={ids.status}
                  className={inputClass}
                  value={filters.status}
                  onChange={(e) => changeFilters({ status: e.target.value as RequestFilters["status"] })}
                >
                  <option value="open">All active</option>
                  {[...BOARD_STATUSES, "closed" as const].map((s) => (
                    <option key={s} value={s}>
                      {statusLabel(s, true)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={ids.category} className="text-xs font-medium text-muted-foreground">
                  Category
                </label>
                <select
                  id={ids.category}
                  className={inputClass}
                  value={filters.category}
                  onChange={(e) => changeFilters({ category: e.target.value as RequestFilters["category"] })}
                >
                  <option value="">All categories</option>
                  {REQUEST_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {REQUEST_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={ids.assignee} className="text-xs font-medium text-muted-foreground">
                  Assigned to
                </label>
                <select
                  id={ids.assignee}
                  className={inputClass}
                  value={filters.assignee}
                  onChange={(e) => changeFilters({ assignee: e.target.value })}
                >
                  <option value="">Anyone</option>
                  <option value="me">Me</option>
                  <option value="unassigned">Unassigned</option>
                  {assignees.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={ids.from} className="text-xs font-medium text-muted-foreground">
                  Raised from
                </label>
                <input
                  id={ids.from}
                  type="date"
                  className={inputClass}
                  value={filters.from}
                  max={filters.to || undefined}
                  onChange={(e) => changeFilters({ from: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor={ids.to} className="text-xs font-medium text-muted-foreground">
                  Raised to
                </label>
                <input
                  id={ids.to}
                  type="date"
                  className={inputClass}
                  value={filters.to}
                  min={filters.from || undefined}
                  onChange={(e) => changeFilters({ to: e.target.value })}
                />
              </div>
            </fieldset>
          ) : null}

          {moveError ? (
            <Notice tone="error" title="That didn’t work">
              {moveError}
            </Notice>
          ) : null}

          {list.kind === "loading" ? (
            <p role="status" className="py-12 text-center text-muted-foreground">
              Loading requests…
            </p>
          ) : list.kind === "error" ? (
            <Notice tone="error" title="We couldn’t load requests">
              {requestErrorCopy(list.error, "Please try again in a moment.")}{" "}
              <button
                type="button"
                className="font-medium underline underline-offset-2"
                onClick={() => {
                  setList({ kind: "loading" });
                  setReload((n) => n + 1);
                }}
              >
                Try again
              </button>
            </Notice>
          ) : items.length === 0 ? (
            <div className="rounded-[20px] bg-card p-8 text-center shadow-card">
              <p className="font-semibold tracking-tight">
                {hr
                  ? "No requests match these filters"
                  : filters.status === "closed"
                    ? "No closed requests"
                    : "No active requests"}
              </p>
              <p className="mx-auto mt-1 max-w-md text-sm text-pretty text-muted-foreground">
                {hr
                  ? "New requests appear here as soon as employees raise them."
                  : "When the assistant can’t answer, you can raise a request from its reply, or start one here."}
              </p>
            </div>
          ) : showBoard ? (
            <Board items={items} onMove={(r, to) => void move(r, to)} />
          ) : (
            <ul className="grid gap-3 md:grid-cols-2" aria-label="Requests">
              {items.map((r) => (
                <li key={r.id}>
                  <RequestCard request={r} hr={hr} />
                </li>
              ))}
            </ul>
          )}

          {list.kind === "ready" && list.nextCursor ? (
            <div className="text-center">
              <button
                type="button"
                className={rowButton}
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? "Loading…" : "Show more"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Kanban by status. Columns stack on small screens; each card has a "Move to" menu instead of drag-and-drop. */
function Board({
  items,
  onMove,
}: {
  items: HrRequestSummary[];
  onMove: (r: HrRequestSummary, to: RequestStatus) => void;
}) {
  const columns = BOARD_STATUSES.map((status) => ({
    status,
    items: items.filter((r) => r.status === status),
  }));
  return (
    <div className="fy-scroll -mx-1 grid gap-3 overflow-x-auto px-1 pb-2 lg:grid-flow-col lg:auto-cols-[minmax(15rem,1fr)]">
      {columns.map((c) => (
        <section
          key={c.status}
          aria-labelledby={`col-${c.status}`}
          className="flex min-w-0 flex-col gap-2.5 rounded-[18px] p-2.5 shadow-[inset_0_0_0_1px_var(--border)]"
        >
          <h2 id={`col-${c.status}`} className="flex items-center gap-2 px-1 pt-1 text-sm font-semibold">
            <span aria-hidden="true" className={`size-2 rounded-full ${STATUS_DOT[c.status]}`} />
            {statusLabel(c.status, true)}
            <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
              {c.items.length}
            </span>
          </h2>
          {c.items.length === 0 ? (
            <p className="px-1 pb-2 text-xs text-muted-foreground">Nothing here</p>
          ) : null}
          {c.items.map((r) => (
            <RequestCard key={r.id} request={r} hr compact>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>Move to</span>
                <select
                  className="fy-focus min-h-9 flex-1 rounded-lg border border-border bg-card px-2 text-xs text-foreground"
                  value=""
                  aria-label={`Move request #${r.number} to`}
                  onChange={(e) => {
                    if (e.target.value) onMove(r, e.target.value as RequestStatus);
                  }}
                >
                  <option value="">Choose…</option>
                  {HR_TRANSITIONS[r.status].map((s) => (
                    <option key={s} value={s}>
                      {statusLabel(s, true)}
                    </option>
                  ))}
                </select>
              </label>
            </RequestCard>
          ))}
        </section>
      ))}
    </div>
  );
}
