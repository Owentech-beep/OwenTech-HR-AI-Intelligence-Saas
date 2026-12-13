import type { Citation } from "@owentech/shared";
import { citationNumber, parseAnswer, type Segment } from "../../lib/assistant";

interface AnswerTextProps {
  text: string;
  citations: Citation[];
  /** The source currently opened below the answer. */
  openLabel: string | null;
  onCite: (label: string) => void;
  /** Prefix for the ids of the source panels (aria-controls). */
  sourceIdPrefix: string;
}

/**
 * The assistant's answer as paragraphs and bullets, with [S1] markers shown as small numbered chips. Every
 * piece of model text is a React text node: nothing is ever rendered as HTML (threat model T17).
 */
export function AnswerText({ text, citations, openLabel, onCite, sourceIdPrefix }: AnswerTextProps) {
  const byLabel = new Map(citations.map((c) => [c.label, c]));

  function renderSegments(segments: Segment[]) {
    return segments.map((s, i) => {
      if (s.kind === "text") return <span key={i}>{s.text}</span>;
      const c = byLabel.get(s.label);
      // The server validated every marker; an unknown one stays visible as plain text rather than a fake link.
      if (!c) return <span key={i}>[{s.label}]</span>;
      const open = openLabel === s.label;
      return (
        <button
          key={i}
          type="button"
          onClick={() => onCite(s.label)}
          aria-expanded={open}
          aria-controls={`${sourceIdPrefix}-${s.label}`}
          aria-label={`Source ${citationNumber(s.label)}: ${c.documentTitle}`}
          title={c.documentTitle}
          className={`fy-focus mx-0.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-full px-1.5 align-middle text-[11px] font-semibold tabular-nums transition-colors ${
            open ? "fy-primary" : "bg-brand-soft text-brand-text hover:bg-brand-100"
          }`}
        >
          {citationNumber(s.label)}
        </button>
      );
    });
  }

  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed text-pretty text-foreground">
      {parseAnswer(text).map((block, i) =>
        block.kind === "paragraph" ? (
          <p key={i}>{renderSegments(block.segments)}</p>
        ) : (
          <ul key={i} className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
            {block.items.map((item, j) => (
              <li key={j}>{renderSegments(item)}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
