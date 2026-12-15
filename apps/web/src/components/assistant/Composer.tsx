import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp } from "lucide-react";
import { ASSISTANT_QUESTION_MAX, ASSISTANT_QUESTION_MIN } from "@owentech/shared";

interface ComposerProps {
  onSend: (question: string) => void;
  /** Disabled while an answer is being prepared, or when the assistant isn't available. */
  disabled: boolean;
  placeholder?: string;
  /** Pre-fills the box (example questions); changes are picked up when the value changes. */
  draft?: { text: string; key: number };
}

/** Question box: Enter sends, Shift+Enter adds a line. Shows a character counter near the limit. */
export function Composer({ onSend, disabled, placeholder, draft }: ComposerProps) {
  const id = useId();
  const hintId = useId();
  const [text, setText] = useState("");
  const [draftKey, setDraftKey] = useState<number | null>(null);
  // Adopt a new draft during render (no effect needed): React re-renders immediately with it.
  if (draft && draft.key !== draftKey) {
    setDraftKey(draft.key);
    setText(draft.text);
  }

  const length = text.trim().length;
  const tooLong = text.length > ASSISTANT_QUESTION_MAX;
  const canSend = !disabled && length >= ASSISTANT_QUESTION_MIN && !tooLong;

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSend) return;
    onSend(text.trim());
    setText("");
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <form
      onSubmit={submit}
      // The textarea has no ring of its own; the whole box shows keyboard focus (WCAG 2.4.7).
      className="rounded-[18px] bg-card p-2 shadow-card has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-[var(--fy-600)]"
      aria-busy={disabled}
    >
      <label htmlFor={id} className="sr-only">
        Your question
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={2}
        disabled={disabled}
        placeholder={placeholder ?? "Ask about leave, working hours, benefits…"}
        aria-describedby={hintId}
        aria-invalid={tooLong || undefined}
        className="block max-h-48 min-h-14 w-full resize-none bg-transparent px-3 py-2 text-[15px] text-foreground [field-sizing:content] placeholder:text-muted-foreground focus-visible:outline-none disabled:cursor-not-allowed"
      />
      <div className="flex items-center justify-between gap-3 pl-3">
        <p id={hintId} className="text-xs text-muted-foreground">
          <span className={tooLong ? "font-medium text-danger" : "tabular-nums"}>
            {text.length.toLocaleString("en-ZA")} / {ASSISTANT_QUESTION_MAX.toLocaleString("en-ZA")}
          </span>
          <span className="hidden sm:inline"> · Enter to send, Shift+Enter for a new line</span>
        </p>
        <button
          type="submit"
          disabled={!canSend}
          aria-label="Send question"
          className="fy-focus fy-primary inline-flex size-10 flex-none items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ArrowUp aria-hidden="true" className="size-5" />
        </button>
      </div>
    </form>
  );
}
