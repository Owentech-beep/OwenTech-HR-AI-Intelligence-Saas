/**
 * "Luma spin" loader (21st community component), in the Fernly brand green. Two rounded outlines chase each
 * other around a square. The animation lives in index.css (`.luma-spin`), not in an inline <style>, so it works
 * under the app's Content-Security-Policy. With reduced motion the outlines rest in opposite corners.
 * Decorative only: pair it with visible text (see LoadingState).
 */
export function LumaSpin({ size = 65, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`luma-spin ${className}`}
      style={{ width: size, ["--luma-stroke" as string]: size < 40 ? "2.5px" : "3px" }}
    >
      <span />
      <span />
    </span>
  );
}

interface LoadingStateProps {
  /** What is loading, shown under the spinner and read by screen readers ("Loading documents…"). */
  label: string;
  /** "page" for a whole page or section, "compact" inside a card or side panel. */
  size?: "page" | "compact";
  /** Spacing and layout around it (defaults: py-12 for a page, py-4 for compact). */
  className?: string;
}

/** A loading section: the spinner above its label, announced politely as a status. */
export function LoadingState({ label, size = "page", className }: LoadingStateProps) {
  const page = size === "page";
  return (
    <div
      role="status"
      className={`flex flex-col items-center justify-center text-center text-muted-foreground ${
        page ? "gap-4" : "gap-2.5 text-sm"
      } ${className ?? (page ? "py-12" : "py-4")}`}
    >
      <LumaSpin size={page ? 56 : 30} />
      <span>{label}</span>
    </div>
  );
}
