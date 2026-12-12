import type { ReactNode } from "react";

type Tone = "info" | "success" | "warning" | "error";

const TONE_STYLE: Record<Tone, string> = {
  info: "border-brand-100 bg-brand-50 text-brand-900",
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-900",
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
