import type { ReactNode } from "react";

type Tone = "info" | "success" | "warning" | "error";

const TONE_STYLE: Record<Tone, string> = {
  info: "border-brand-line bg-brand-soft text-brand-text",
  success: "border-brand-line bg-brand-soft text-brand-text",
  warning: "border-warning/30 bg-warning-soft text-warning",
  error: "border-danger/30 bg-danger-soft text-danger",
};

interface NoticeProps {
  tone: Tone;
  title: string;
  children?: ReactNode;
  /** Announce immediately (errors). Other tones are announced politely. */
  assertive?: boolean;
}

/** Inline banner for page-level states (errors, suspended company, empty states). Renders text only. */
export function Notice({ tone, title, children, assertive = tone === "error" }: NoticeProps) {
  return (
    <div role={assertive ? "alert" : "status"} className={`rounded-xl border p-4 ${TONE_STYLE[tone]}`}>
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 text-sm text-pretty">{children}</div> : null}
    </div>
  );
}
