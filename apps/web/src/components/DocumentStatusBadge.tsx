import type { DocumentStatus } from "@owentech/shared";

const STATUS: Record<DocumentStatus, { label: string; className: string; dot: string }> = {
  uploading: { label: "Upload not finished", className: "bg-slate-100 text-slate-700", dot: "bg-slate-400" },
  queued: { label: "Queued", className: "bg-brand-50 text-brand-700", dot: "bg-brand-600" },
  processing: {
    label: "Processing",
    className: "bg-brand-50 text-brand-700",
    dot: "bg-brand-600 motion-safe:animate-pulse",
  },
  active: { label: "In use", className: "bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" },
  failed: { label: "Needs attention", className: "bg-red-50 text-red-800", dot: "bg-red-500" },
  archived: { label: "Archived", className: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
};

export function documentStatusLabel(status: DocumentStatus): string {
  return STATUS[status].label;
}

/** Status pill for a knowledge document. Text carries the meaning; the dot is decoration. */
export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  const s = STATUS[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${s.className}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}
