import { useEffect, useState } from "react";
import { fetchHealth } from "../lib/api";

type ApiState = "checking" | "online" | "offline";

const STATUS_STYLE: Record<ApiState, { label: string; dot: string }> = {
  checking: { label: "Checking API…", dot: "bg-slate-400" },
  online: { label: "API online", dot: "bg-emerald-500" },
  offline: { label: "API unreachable", dot: "bg-red-500" },
};

const MODULES = [
  {
    title: "HR assistant",
    body: "Answers from your approved policies, with sources — or a safe hand-off to HR.",
  },
  {
    title: "Knowledge base",
    body: "Upload handbooks and policies (PDF, DOCX) into a private company workspace.",
  },
  { title: "HR requests", body: "Employees raise requests; HR triages, assigns and resolves them." },
  { title: "Usage & dashboards", body: "Plan usage, request volumes and unanswered-question trends." },
];

export function HomePage() {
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

  const status = STATUS_STYLE[api];

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          Reliable HR answers for every employee
        </h1>
        <p className="max-w-2xl text-pretty text-slate-600">
          OwenTech HR Intelligence gives your team fast, source-cited answers from your own HR policies and a
          structured way to reach HR. This is the development skeleton — features arrive milestone by
          milestone.
        </p>
        <p
          role="status"
          className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-sm"
        >
          <span aria-hidden="true" className={`size-2 rounded-full ${status.dot}`} />
          {status.label}
        </p>
      </section>

      <section aria-labelledby="modules-heading" className="space-y-3">
        <h2 id="modules-heading" className="text-sm font-medium tracking-wide text-slate-500 uppercase">
          Coming in the MVP
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2">
          {MODULES.map((m) => (
            <li key={m.title} className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-medium text-slate-900">{m.title}</h3>
              <p className="mt-1 text-sm text-slate-600">{m.body}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
