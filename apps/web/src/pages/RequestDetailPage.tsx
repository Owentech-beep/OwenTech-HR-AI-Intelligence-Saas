import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useLocation, useParams } from "react-router";
import { ChevronLeft, MessageSquareText } from "lucide-react";
import {
  ErrorCode,
  HR_TRANSITIONS,
  REQUEST_CATEGORIES,
  REQUEST_CATEGORY_LABELS,
  REQUEST_PRIORITIES,
  REQUEST_PRIORITY_LABELS,
  REQUEST_TEXT_MAX,
  type HrRequestDetail,
  type HrRequestSummary,
  type RequestPerson,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { rowButton, primaryButton, secondaryButton } from "../components/buttons";
import { PriorityBadge, StatusBadge, statusLabel } from "../components/requests/RequestBits";
import { ApiError } from "../lib/api";
import {
  addComment,
  dateTime,
  fetchRequest,
  listAssignees,
  requestErrorCopy,
  shortDate,
  updateRequest,
} from "../lib/requests";

const fieldClass =
  "mt-1 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none disabled:opacity-60";

type Load =
  { kind: "loading" } | { kind: "error"; error: unknown } | { kind: "ready"; data: HrRequestDetail };

/** One HR request: details, the reply thread, and — for admins/HR managers — the handling controls. */
export function RequestDetailPage() {
  const { requestId = "" } = useParams();
  const location = useLocation();
  const { getAccessToken } = useAuth();
  const flash = location.state as { created?: boolean; existing?: boolean } | null;
  const replyId = useId();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [assignees, setAssignees] = useState<RequestPerson[]>([]);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => {
        if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
        return fetchRequest(requestId, { accessToken, signal: ac.signal });
      })
      .then((data) => {
        if (!ac.signal.aborted) setLoad({ kind: "ready", data });
      })
      .catch((error: unknown) => {
        if (!ac.signal.aborted) setLoad({ kind: "error", error });
      });
    return () => ac.abort();
  }, [getAccessToken, requestId, reload]);

  const manage = load.kind === "ready" && load.data.can.manage;
  useEffect(() => {
    if (!manage) return;
    const ac = new AbortController();
    void getAccessToken().then(async (accessToken) => {
      if (!accessToken) return;
      try {
        const people = await listAssignees({ accessToken, signal: ac.signal });
        if (!ac.signal.aborted) setAssignees(people);
      } catch {
        // The assignee menu then offers only the current assignee and "Unassigned".
      }
    });
    return () => ac.abort();
  }, [getAccessToken, manage]);

  async function run(action: (accessToken: string) => Promise<HrRequestSummary | void>, fallback: string) {
    setBusy(true);
    setActionError(null);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      const updated = await action(accessToken);
      // Show a change the server confirmed straight away, so a field doesn't jump back to its old value while
      // the full refresh (comments, history) is on its way. Found by the E2E journey on the slow dev database.
      if (updated) {
        setLoad((prev) =>
          prev.kind === "ready"
            ? { ...prev, data: { ...prev.data, request: { ...prev.data.request, ...updated } } }
            : prev,
        );
      }
      setReload((n) => n + 1);
    } catch (err) {
      setActionError(requestErrorCopy(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  function sendReply(e: FormEvent) {
    e.preventDefault();
    const text = reply.trim();
    if (!text) return;
    void run(async (accessToken) => {
      await addComment(requestId, text, { accessToken });
      setReply("");
    }, "We couldn’t send your reply.");
  }

  const back = (
    <Link to="/requests" className={`${rowButton} -ml-3`}>
      <ChevronLeft aria-hidden="true" className="size-4" />
      HR requests
    </Link>
  );

  if (load.kind === "loading") {
    return (
      <div className="space-y-4">
        {back}
        <p role="status" className="py-12 text-center text-muted-foreground">
          Loading request…
        </p>
      </div>
    );
  }
  if (load.kind === "error") {
    return (
      <div className="space-y-4">
        {back}
        <Notice tone="error" title="Request unavailable">
          {requestErrorCopy(load.error, "We couldn’t load this request.")}
        </Notice>
      </div>
    );
  }

  const { request: r, comments, can } = load.data;
  const hr = can.manage;

  return (
    <div className="space-y-5">
      {back}

      {flash?.created ? (
        <Notice tone="success" title={`Request #${r.number} sent`} assertive={false}>
          Your HR team has been told. You’ll see their replies here.
        </Notice>
      ) : flash?.existing ? (
        <Notice tone="info" title="You already raised a request for this" assertive={false}>
          This is the request you created from that answer earlier.
        </Notice>
      ) : null}

      <header className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="font-semibold text-foreground tabular-nums">Request #{r.number}</span>
          <span aria-hidden="true">·</span>
          <span>{REQUEST_CATEGORY_LABELS[r.category]}</span>
          <StatusBadge status={r.status} hr={hr} />
          <PriorityBadge priority={r.priority} />
        </p>
        <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.03em] break-words sm:text-[30px]">
          {r.subject}
        </h1>
        <p className="text-sm text-muted-foreground">
          {hr ? `Raised by ${r.requester.name} on ` : "Raised on "}
          {shortDate(r.createdAt)}
          {r.assignee
            ? ` · ${hr ? "Assigned to" : "Handled by"} ${r.assignee.name}`
            : hr
              ? " · Unassigned"
              : ""}
          {r.dueAt ? ` · Due ${shortDate(r.dueAt)}` : ""}
          {r.status === "resolved" && r.resolvedAt ? ` · Resolved ${shortDate(r.resolvedAt)}` : ""}
        </p>
        {r.conversationId ? (
          <Link to={`/assistant/${r.conversationId}`} className={`${rowButton} -ml-3`}>
            <MessageSquareText aria-hidden="true" className="mr-1.5 size-4" />
            Open the assistant conversation
          </Link>
        ) : null}
      </header>

      {actionError ? (
        <Notice tone="error" title="That didn’t work">
          {actionError}
        </Notice>
      ) : null}

      <div className={`grid gap-5 ${hr ? "lg:grid-cols-[minmax(0,1fr)_20rem]" : ""}`}>
        <div className="space-y-4">
          <section aria-label="Details" className="rounded-[20px] bg-card p-5 shadow-card">
            <h2 className="text-sm font-semibold text-muted-foreground">Details</h2>
            <p className="mt-2 text-[15px] whitespace-pre-wrap break-words text-foreground">
              {r.description || <span className="text-muted-foreground">No details were added.</span>}
            </p>
          </section>

          <section aria-labelledby="h-thread" className="space-y-3">
            <h2 id="h-thread" className="px-1 text-sm font-semibold text-muted-foreground">
              Replies
            </h2>
            {comments.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">
                {hr ? "No replies yet." : "No replies yet. HR will reply here."}
              </p>
            ) : (
              <ol className="space-y-3">
                {comments.map((c) => (
                  <li
                    key={c.id}
                    className={`max-w-[40rem] rounded-[18px] p-4 ${
                      c.fromHr ? "bg-card shadow-card" : "ml-auto bg-brand-soft"
                    }`}
                  >
                    <p className="text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{c.author.name}</span>
                      {c.fromHr ? " · HR" : ""} · {dateTime(c.createdAt)}
                    </p>
                    <p className="mt-1 text-[15px] whitespace-pre-wrap break-words">{c.body}</p>
                  </li>
                ))}
              </ol>
            )}

            {can.comment ? (
              <form onSubmit={sendReply} className="rounded-[18px] bg-card p-3 shadow-card" aria-busy={busy}>
                <label htmlFor={replyId} className="sr-only">
                  Your reply
                </label>
                <textarea
                  id={replyId}
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  rows={3}
                  maxLength={REQUEST_TEXT_MAX}
                  disabled={busy}
                  placeholder={hr ? "Reply to the employee…" : "Reply to HR…"}
                  className="block w-full resize-y bg-transparent px-2 py-1.5 text-[15px] focus-visible:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 px-2 pt-1">
                  <p className="text-xs text-pretty text-muted-foreground">
                    {can.replyReopens
                      ? "Replying will reopen this request."
                      : "Don’t include ID numbers, bank or medical details."}
                  </p>
                  <button type="submit" className={primaryButton} disabled={busy || !reply.trim()}>
                    {busy ? "Sending…" : "Send reply"}
                  </button>
                </div>
              </form>
            ) : r.status === "closed" ? (
              <p className="px-1 text-sm text-muted-foreground">
                This request is closed. Raise a new request if you need more help.
              </p>
            ) : (
              <p className="px-1 text-sm text-muted-foreground">
                This request was resolved more than 14 days ago. Raise a new request if you need more help.
              </p>
            )}

            {can.withdraw ? (
              confirmWithdraw ? (
                <div className="flex flex-wrap items-center gap-3 rounded-[18px] bg-card p-4 shadow-card">
                  <p className="text-sm">Withdraw this request? HR will see it as closed.</p>
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        async (t) => await updateRequest(requestId, { status: "closed" }, { accessToken: t }),
                        "We couldn’t withdraw the request.",
                      )
                    }
                  >
                    Withdraw request
                  </button>
                  <button type="button" className={rowButton} onClick={() => setConfirmWithdraw(false)}>
                    Keep it open
                  </button>
                </div>
              ) : (
                <button type="button" className={rowButton} onClick={() => setConfirmWithdraw(true)}>
                  Withdraw request
                </button>
              )
            ) : null}
          </section>
        </div>

        {hr ? (
          <aside
            aria-labelledby="h-handle"
            className="h-fit space-y-4 rounded-[20px] bg-card p-5 shadow-card"
          >
            <h2 id="h-handle" className="font-semibold tracking-tight">
              Handle this request
            </h2>
            <HrField label="Status">
              {(id) => (
                <select
                  id={id}
                  className={fieldClass}
                  value={r.status}
                  disabled={busy || r.status === "closed"}
                  onChange={(e) => {
                    const value = e.target.value;
                    void run(
                      async (t) =>
                        await updateRequest(
                          requestId,
                          { status: value as typeof r.status },
                          { accessToken: t },
                        ),
                      "We couldn’t change the status.",
                    );
                  }}
                >
                  <option value={r.status}>{statusLabel(r.status, true)}</option>
                  {HR_TRANSITIONS[r.status].map((s) => (
                    <option key={s} value={s}>
                      {statusLabel(s, true)}
                    </option>
                  ))}
                </select>
              )}
            </HrField>
            <HrField label="Assigned to">
              {(id) => (
                <select
                  id={id}
                  className={fieldClass}
                  value={r.assignee?.userId ?? ""}
                  disabled={busy || r.status === "closed"}
                  onChange={(e) => {
                    const value = e.target.value;
                    void run(
                      async (t) =>
                        await updateRequest(
                          requestId,
                          { assignedToUserId: value || null },
                          { accessToken: t },
                        ),
                      "We couldn’t change who it’s assigned to.",
                    );
                  }}
                >
                  <option value="">Unassigned</option>
                  {r.assignee && !assignees.some((a) => a.userId === r.assignee!.userId) ? (
                    <option value={r.assignee.userId}>{r.assignee.name}</option>
                  ) : null}
                  {assignees.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </HrField>
            <HrField label="Priority">
              {(id) => (
                <select
                  id={id}
                  className={fieldClass}
                  value={r.priority}
                  disabled={busy || r.status === "closed"}
                  onChange={(e) => {
                    const value = e.target.value;
                    void run(
                      async (t) =>
                        await updateRequest(
                          requestId,
                          { priority: value as typeof r.priority },
                          { accessToken: t },
                        ),
                      "We couldn’t change the priority.",
                    );
                  }}
                >
                  {REQUEST_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {REQUEST_PRIORITY_LABELS[p]}
                    </option>
                  ))}
                </select>
              )}
            </HrField>
            <HrField label="Category">
              {(id) => (
                <select
                  id={id}
                  className={fieldClass}
                  value={r.category}
                  disabled={busy || r.status === "closed"}
                  onChange={(e) => {
                    const value = e.target.value;
                    void run(
                      async (t) =>
                        await updateRequest(
                          requestId,
                          { category: value as typeof r.category },
                          { accessToken: t },
                        ),
                      "We couldn’t change the category.",
                    );
                  }}
                >
                  {REQUEST_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {REQUEST_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              )}
            </HrField>
            <HrField label="Due date">
              {(id) => (
                <input
                  id={id}
                  type="date"
                  className={fieldClass}
                  value={
                    r.dueAt
                      ? new Date(r.dueAt).toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" })
                      : ""
                  }
                  disabled={busy || r.status === "closed"}
                  onChange={(e) => {
                    const value = e.target.value;
                    void run(
                      async (t) =>
                        await updateRequest(
                          requestId,
                          // 17:00 that day, South African time.
                          { dueAt: value ? `${value}T17:00:00+02:00` : null },
                          { accessToken: t },
                        ),
                      "We couldn’t change the due date.",
                    );
                  }}
                />
              )}
            </HrField>
            {r.firstResponseAt ? (
              <p className="text-xs text-muted-foreground">First response {dateTime(r.firstResponseAt)}</p>
            ) : (
              <p className="text-xs text-muted-foreground">No response yet.</p>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

function HrField({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
