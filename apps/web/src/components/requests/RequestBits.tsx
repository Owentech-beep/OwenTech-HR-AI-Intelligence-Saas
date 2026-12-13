import { Link } from "react-router";
import { MessageSquare, Sparkles } from "lucide-react";
import {
  REQUEST_CATEGORY_LABELS,
  REQUEST_PRIORITY_LABELS,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_LABELS_HR,
  type HrRequestSummary,
  type RequestPriority,
  type RequestStatus,
} from "@owentech/shared";
import { shortDate } from "../../lib/requests";

const STATUS_STYLE: Record<RequestStatus, { className: string; dot: string }> = {
  open: { className: "bg-info-soft text-info", dot: "bg-info" },
  triaged: { className: "bg-muted text-foreground", dot: "bg-hatch" },
  in_progress: { className: "bg-brand-soft text-brand-text", dot: "bg-brand-600" },
  waiting_for_employee: { className: "bg-warning-soft text-warning", dot: "bg-warning" },
  resolved: { className: "bg-brand-soft text-brand-text", dot: "bg-brand-strong" },
  closed: { className: "bg-muted text-muted-foreground", dot: "bg-faint" },
};

export const STATUS_DOT: Record<RequestStatus, string> = Object.fromEntries(
  Object.entries(STATUS_STYLE).map(([k, v]) => [k, v.dot]),
) as Record<RequestStatus, string>;

export function statusLabel(status: RequestStatus, hr: boolean): string {
  return (hr ? REQUEST_STATUS_LABELS_HR : REQUEST_STATUS_LABELS)[status];
}

/** Status pill. Text carries the meaning; the dot is decoration. */
export function StatusBadge({ status, hr }: { status: RequestStatus; hr: boolean }) {
  const s = STATUS_STYLE[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${s.className}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${s.dot}`} />
      {statusLabel(status, hr)}
    </span>
  );
}

const PRIORITY_STYLE: Record<RequestPriority, string> = {
  low: "text-muted-foreground",
  normal: "text-muted-foreground",
  high: "bg-warning-soft text-warning",
  urgent: "bg-danger-soft text-danger",
};

/** Shown only when it matters (high/urgent) unless `always`. */
export function PriorityBadge({ priority, always = false }: { priority: RequestPriority; always?: boolean }) {
  if (!always && (priority === "low" || priority === "normal")) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${PRIORITY_STYLE[priority]}`}
    >
      {REQUEST_PRIORITY_LABELS[priority]} priority
    </span>
  );
}

/**
 * One request as a card (board) or row (list). The subject is employee-written text: rendered as a text node.
 * The whole card is a link to the request; `children` (e.g. the board's move menu) sits outside the link.
 */
export function RequestCard({
  request: r,
  hr,
  children,
  compact = false,
}: {
  request: HrRequestSummary;
  hr: boolean;
  children?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <article
      className="rounded-[16px] bg-card shadow-card transition-shadow hover:shadow-pop"
      aria-label={`Request #${r.number}`}
    >
      <Link to={`/requests/${r.id}`} className="fy-focus block rounded-[16px] p-3.5">
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground tabular-nums">#{r.number}</span>
          <span aria-hidden="true">·</span>
          <span>{REQUEST_CATEGORY_LABELS[r.category]}</span>
          {r.source === "assistant" ? (
            <span className="inline-flex items-center gap-1" title="Raised from the HR assistant">
              <Sparkles aria-hidden="true" className="size-3" />
              <span className="sr-only">from the assistant</span>
            </span>
          ) : null}
        </span>
        <span className="mt-1.5 block font-medium break-words text-foreground">{r.subject}</span>
        <span className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {compact ? null : <StatusBadge status={r.status} hr={hr} />}
          <PriorityBadge priority={r.priority} />
          {r.commentCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <MessageSquare aria-hidden="true" className="size-3.5" />
              {r.commentCount}
              <span className="sr-only">{r.commentCount === 1 ? "reply" : "replies"}</span>
            </span>
          ) : null}
        </span>
        <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {hr ? <span>From {r.requester.name}</span> : null}
          <span>
            {r.assignee
              ? `${hr ? "With" : "Handled by"} ${r.assignee.name}`
              : hr
                ? "Unassigned"
                : "Waiting for HR"}
          </span>
          <span>Raised {shortDate(r.createdAt)}</span>
          {r.dueAt ? <span>Due {shortDate(r.dueAt)}</span> : null}
        </span>
      </Link>
      {children ? <div className="border-t border-border px-3.5 py-2">{children}</div> : null}
    </article>
  );
}
