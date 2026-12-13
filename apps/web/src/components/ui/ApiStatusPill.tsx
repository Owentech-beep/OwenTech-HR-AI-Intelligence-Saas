import { useEffect, useState } from "react";
import { fetchHealth } from "../../lib/api";

type ApiState = "checking" | "online" | "offline";

const STATUS: Record<ApiState, { label: string; dot: string }> = {
  checking: { label: "Checking API…", dot: "bg-hatch" },
  online: { label: "API online", dot: "bg-brand-600" },
  offline: { label: "API unreachable", dot: "bg-danger" },
};

/** Development builds only: shows whether the local API answers its health check. */
export function ApiStatusPill() {
  const [api, setApi] = useState<ApiState>("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then(() => setApi("online"))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("Health check failed", err);
          setApi("offline");
        }
      });
    return () => controller.abort();
  }, []);

  const s = STATUS[api];
  return (
    <p
      role="status"
      className="hidden items-center gap-2 rounded-full bg-card px-3.5 py-2 text-[13px] font-medium text-muted-foreground md:inline-flex"
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${s.dot}`} />
      <span className="text-warning">Dev build</span>
      <span aria-hidden="true">·</span>
      {s.label}
    </p>
  );
}
