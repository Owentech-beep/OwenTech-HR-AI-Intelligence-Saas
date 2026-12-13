import { Link } from "react-router";
import { MessageSquare } from "lucide-react";
import type { ConversationStatus, ConversationSummary } from "@owentech/shared";
import { Segmented } from "../ui/Segmented";

interface ConversationListProps {
  filter: ConversationStatus;
  onFilter: (f: ConversationStatus) => void;
  state:
    | { kind: "loading" }
    | { kind: "error" }
    | { kind: "ready"; items: ConversationSummary[]; hasMore: boolean };
  selectedId: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
}

const dateFormat = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short" });
const timeFormat = new Intl.DateTimeFormat("en-ZA", { hour: "2-digit", minute: "2-digit" });

export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? timeFormat.format(d) : dateFormat.format(d);
}

/** The person's own conversations, newest first (nobody else's are ever listed). */
export function ConversationList({
  filter,
  onFilter,
  state,
  selectedId,
  loadingMore,
  onLoadMore,
  onRetry,
}: ConversationListProps) {
  return (
    <nav aria-label="Your conversations" className="flex min-h-0 flex-col gap-3">
      <Segmented
        id="assistant-filter"
        label="Show conversations"
        value={filter}
        onChange={onFilter}
        options={[
          { id: "active", label: "Recent" },
          { id: "archived", label: "Archived" },
        ]}
      />
      {state.kind === "loading" ? (
        <p role="status" className="px-2 py-4 text-sm text-muted-foreground">
          Loading conversations…
        </p>
      ) : null}
      {state.kind === "error" ? (
        <div role="alert" className="px-2 py-2 text-sm text-danger">
          We couldn’t load your conversations.{" "}
          <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2">
            Try again
          </button>
        </div>
      ) : null}
      {state.kind === "ready" && state.items.length === 0 ? (
        <p className="px-2 py-4 text-sm text-muted-foreground">
          {filter === "active"
            ? "No conversations yet. Ask your first question."
            : "No archived conversations."}
        </p>
      ) : null}
      {state.kind === "ready" && state.items.length > 0 ? (
        <ul className="fy-scroll -mx-1 min-h-0 space-y-1 overflow-y-auto px-1">
          {state.items.map((c) => {
            const current = c.id === selectedId;
            return (
              <li key={c.id}>
                <Link
                  to={`/assistant/${c.id}`}
                  aria-current={current ? "page" : undefined}
                  className={`fy-focus flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-sm transition-colors ${
                    current ? "bg-brand-soft text-brand-text" : "text-foreground hover:bg-muted"
                  }`}
                >
                  <MessageSquare aria-hidden="true" className="mt-0.5 size-4 flex-none opacity-70" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 font-medium">{c.title}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {whenLabel(c.lastMessageAt)}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {state.kind === "ready" && state.hasMore ? (
        <button
          type="button"
          onClick={onLoadMore}
          disabled={loadingMore}
          className="fy-focus self-start rounded-full px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {loadingMore ? "Loading…" : "Show older"}
        </button>
      ) : null}
    </nav>
  );
}
