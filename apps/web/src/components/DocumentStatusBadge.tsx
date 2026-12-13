import type { DocumentStatus } from "@owentech/shared";

const STATUS: Record<DocumentStatus, { label: string; className: string; dot: string }> = {
  uploading: { label: "Upload not finished", className: "bg-muted text-foreground", dot: "bg-faint" },
  queued: { label: "Queued", className: "bg-brand-soft text-brand-text", dot: "bg-brand-600" },
  processing: {
    label: "Processing",
    className: "bg-brand-soft text-brand-text",
    dot: "bg-brand-600 motion-safe:animate-pulse",
  },
  active: { label: "In use", className: "bg-brand-soft text-brand-text", dot: "bg-brand-600" },
  failed: { label: "Needs attention", className: "bg-danger-soft text-danger", dot: "bg-danger" },
  archived: { label: "Archived", className: "bg-muted text-muted-foreground", dot: "bg-faint" },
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
