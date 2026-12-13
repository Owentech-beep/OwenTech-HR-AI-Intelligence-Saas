import { useId, useState } from "react";
import { Link } from "react-router";
import { FileText, Info, ThumbsDown, ThumbsUp } from "lucide-react";
import {
  ABSTAIN_REASON_LABELS,
  FEEDBACK_REASONS,
  FEEDBACK_REASON_LABELS,
  type ChatMessage,
  type FeedbackRating,
  type FeedbackReason,
  type MessageFeedback,
} from "@owentech/shared";
import { citationNumber } from "../../lib/assistant";
import { secondaryButton } from "../buttons";
import { AnswerText } from "./AnswerText";

interface AssistantMessageProps {
  message: ChatMessage;
  /** The employee's question this message answers (pre-fills an HR request from an abstention). */
  question?: string;
  /** Saves feedback; resolves to what the server stored. */
  onFeedback: (rating: FeedbackRating, reason: FeedbackReason | null) => Promise<MessageFeedback>;
}

function whereLabel(pageNumber: number | null, sectionTitle: string | null) {
  return [sectionTitle, pageNumber ? `page ${pageNumber}` : null].filter(Boolean).join(" · ");
}

/** An answer card (with sources) or a calm abstention card with the way to HR, plus feedback. */
export function AssistantMessage({ message, question, onFeedback }: AssistantMessageProps) {
  const idPrefix = useId();
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  const abstained = message.outcome === "abstained";
  const toggle = (label: string) => setOpenLabel((cur) => (cur === label ? null : label));

  return (
    <article
      aria-label={abstained ? "The assistant couldn’t answer" : "Answer from the HR assistant"}
      className={`max-w-[46rem] rounded-[18px] bg-card p-4 shadow-card sm:p-5 ${
        abstained ? "shadow-[inset_4px_0_0_var(--warning),var(--shadow-card)]" : ""
      }`}
    >
      {abstained ? (
        <p className="mb-2 flex items-center gap-2 text-sm font-medium text-warning">
          <Info aria-hidden="true" className="size-4 flex-none" />
          {message.abstainReason ? ABSTAIN_REASON_LABELS[message.abstainReason] : "I couldn’t answer this."}
        </p>
      ) : null}

      <AnswerText
        text={message.content}
        citations={message.citations}
        openLabel={openLabel}
        onCite={toggle}
        sourceIdPrefix={idPrefix}
      />

      {message.citations.length > 0 ? (
        <div className="mt-4">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {message.citations.length === 1 ? "1 source" : `${message.citations.length} sources`}
          </p>
          <ul className="mt-2 space-y-2">
            {message.citations.map((c) => {
              const open = openLabel === c.label;
              const where = whereLabel(c.pageNumber, c.sectionTitle);
              return (
                <li key={c.label} className="rounded-xl border border-border">
                  <button
                    type="button"
                    onClick={() => toggle(c.label)}
                    aria-expanded={open}
                    aria-controls={`${idPrefix}-${c.label}`}
                    className="fy-focus flex w-full items-start gap-3 rounded-xl p-3 text-left hover:bg-muted"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-0.5 inline-flex size-5 flex-none items-center justify-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand-text tabular-nums"
                    >
                      {citationNumber(c.label)}
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-medium text-foreground">
                        <FileText aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
                        <span className="truncate">{c.documentTitle}</span>
                      </span>
                      {where || c.fromEarlierVersion ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {where}
                          {where && c.fromEarlierVersion ? " · " : ""}
                          {c.fromEarlierVersion ? "from an earlier version of this document" : ""}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <div id={`${idPrefix}-${c.label}`} hidden={!open} className="px-3 pb-3">
                    <blockquote className="border-l-2 border-brand-line pl-3 text-sm text-pretty whitespace-pre-line text-foreground">
                      {c.snippet}
                    </blockquote>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {message.suggestHrContact ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* M6: abstentions link to a pre-filled HR request (one per answer; the API returns an existing one). */}
          {abstained ? (
            <Link
              to={`/requests/new?from=${message.id}`}
              state={{ question }}
              className={secondaryButton}
              aria-describedby={`${idPrefix}-hr`}
            >
              Create HR request
            </Link>
          ) : (
            <Link to="/requests/new" className={secondaryButton} aria-describedby={`${idPrefix}-hr`}>
              Ask HR
            </Link>
          )}
          <span id={`${idPrefix}-hr`} className="text-sm text-muted-foreground">
            HR can help with this. Only you and HR will see the request.
          </span>
        </div>
      ) : null}

      <Feedback message={message} onFeedback={onFeedback} />
    </article>
  );
}

function Feedback({ message, onFeedback }: AssistantMessageProps) {
  const groupId = useId();
  const [saved, setSaved] = useState<MessageFeedback | null>(message.feedback);
  const [askReason, setAskReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function save(rating: FeedbackRating, reason: FeedbackReason | null) {
    setBusy(true);
    setError(false);
    try {
      setSaved(await onFeedback(rating, reason));
      setAskReason(rating === "not_helpful" && reason === null);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const iconButton =
    "fy-focus inline-flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-pressed:bg-brand-soft aria-pressed:text-brand-text disabled:opacity-50";

  return (
    <div className="mt-3 border-t border-border pt-2">
      <div className="flex items-center gap-1" role="group" aria-label="Was this helpful?">
        <span className="mr-1 text-xs text-muted-foreground">Helpful?</span>
        <button
          type="button"
          className={iconButton}
          aria-pressed={saved?.rating === "helpful"}
          aria-label="Helpful"
          disabled={busy}
          onClick={() => void save("helpful", null)}
        >
          <ThumbsUp aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          className={iconButton}
          aria-pressed={saved?.rating === "not_helpful"}
          aria-label="Not helpful"
          disabled={busy}
          onClick={() => void save("not_helpful", null)}
        >
          <ThumbsDown aria-hidden="true" className="size-4" />
        </button>
        <span aria-live="polite" className="ml-1 text-xs text-muted-foreground">
          {error
            ? "Couldn’t save your feedback. Try again."
            : saved && !askReason
              ? "Thanks for the feedback."
              : ""}
        </span>
      </div>
      {askReason && saved?.rating === "not_helpful" ? (
        <div role="group" aria-labelledby={groupId} className="mt-2 flex flex-wrap items-center gap-2">
          <span id={groupId} className="text-xs text-muted-foreground">
            What was wrong? (optional)
          </span>
          {FEEDBACK_REASONS.map((r) => (
            <button
              key={r}
              type="button"
              disabled={busy}
              onClick={() => void save("not_helpful", r)}
              className="fy-focus inline-flex h-8 items-center rounded-full px-3 text-xs font-medium shadow-[inset_0_0_0_1.5px_var(--brand-line)] hover:bg-brand-soft disabled:opacity-50"
            >
              {FEEDBACK_REASON_LABELS[r]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
