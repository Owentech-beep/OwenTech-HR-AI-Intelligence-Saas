import { useEffect, useId, useState, type FormEvent } from "react";
import { CircleAlert, CircleCheck, Info, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import {
  ALERT_STATUS_LABELS,
  SEVERITY_LABELS,
  type IncidentListStatus,
  type IncidentSeverity,
  type PlatformIncident,
} from "@owentech/shared";
import { useAuth } from "../../auth/AuthContext";
import { ApiError } from "../../lib/api";
import { fetchIncidents, formatDateTime, resolveIncident, retryIncidentAlert } from "../../lib/usage";
import { Notice } from "../Notice";
import { primaryButton, rowButton, secondaryButton } from "../buttons";
import { Card, CardTitle } from "../ui/Card";
import { Segmented } from "../ui/Segmented";
import { LoadingState } from "../ui/LumaSpin";

/* Severity is shown with an icon AND a word, never colour alone. */
const SEVERITY_LOOK: Record<IncidentSeverity, { icon: LucideIcon; className: string }> = {
  critical: { icon: OctagonAlert, className: "bg-danger-soft text-danger" },
  error: { icon: CircleAlert, className: "bg-danger-soft text-danger" },
  warning: { icon: TriangleAlert, className: "bg-warning-soft text-warning" },
  info: { icon: Info, className: "bg-brand-soft text-brand-text" },
};

function SeverityChip({ severity }: { severity: IncidentSeverity }) {
  const { icon: Icon, className } = SEVERITY_LOOK[severity];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${className}`}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      {SEVERITY_LABELS[severity]}
    </span>
  );
}

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}

function ResolveForm({
  incident,
  busy,
  onResolve,
  onCancel,
}: {
  incident: PlatformIncident;
  busy: boolean;
  onResolve: (note: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [note, setNote] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (note.trim()) onResolve(note.trim());
  };
  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-[14px] bg-muted/60 p-3">
      <label htmlFor={id} className="block text-sm font-medium">
        What fixed it?{" "}
        <span className="font-normal text-muted-foreground">(kept for OwenTech, required)</span>
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={300}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="block w-full rounded-xl border border-border bg-card px-3 py-2 text-[14px] focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
        placeholder={`e.g. ${incident.service === "ai" ? "Anthropic outage ended" : "Restarted the worker"}`}
      />
      <p className="text-xs text-muted-foreground">No names, ID numbers or customer details.</p>
      <div className="flex gap-2">
        <button type="submit" className={primaryButton} disabled={busy || !note.trim()}>
          Mark resolved
        </button>
        <button type="button" className={secondaryButton} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * M8: OwenTech's incidents. Each row is one problem (repeats are counted, not listed), with whether the alert
 * email went out. Resolve needs a note (audited); "Send again" re-queues an alert that couldn't be delivered.
 */
export function IncidentsCard({ onChanged }: { onChanged: () => void }) {
  const { getAccessToken } = useAuth();
  const [status, setStatus] = useState<IncidentListStatus>("open");
  const [list, setList] = useState<PlatformIncident[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [resolving, setResolving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    void (async () => {
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) throw new Error("No session");
        const items = await fetchIncidents(status, { accessToken, signal: ac.signal });
        if (!ac.signal.aborted) {
          setList(items);
          setFailed(false);
        }
      } catch {
        if (!ac.signal.aborted) setFailed(true);
      }
    })();
    return () => ac.abort();
  }, [getAccessToken, status, reload]);

  async function act(fn: (accessToken: string) => Promise<void>, ok: string) {
    setBusy(true);
    setMessage(null);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new Error("No session");
      await fn(accessToken);
      setMessage({ tone: "success", text: ok });
      setResolving(null);
      setReload((n) => n + 1);
      onChanged();
    } catch (err) {
      setMessage({ tone: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="xl:col-span-12" labelledBy="incidents-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle id="incidents-heading">Incidents</CardTitle>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Repeats of the same problem are counted on one row. Alerts never contain customer data.
          </p>
        </div>
        <Segmented
          id="incident-filter"
          label="Show incidents"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setList(null);
          }}
          options={[
            { id: "open", label: "Open" },
            { id: "resolved", label: "Resolved" },
            { id: "all", label: "All" },
          ]}
        />
      </div>

      {message ? (
        <div className="mt-3">
          <Notice tone={message.tone} title={message.text} assertive={message.tone === "error"} />
        </div>
      ) : null}

      {failed ? (
        <p className="mt-4 text-sm text-muted-foreground">Incidents couldn’t load. Try again in a moment.</p>
      ) : list === null ? (
        <LoadingState label="Loading incidents…" size="compact" className="mt-4 py-4" />
      ) : list.length === 0 ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <CircleCheck aria-hidden="true" className="size-4 text-brand-text" />
          {status === "open" ? "No open incidents. All quiet." : "Nothing here yet."}
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {list.map((i) => (
            <li key={i.id} id={`incident-${i.id}`} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityChip severity={i.severity} />
                    <span className="text-xs text-muted-foreground">
                      {i.service} · {i.eventType}
                      {i.detailCode ? ` (${i.detailCode})` : ""} · #{i.id.slice(0, 8)}
                    </span>
                  </div>
                  <p className="mt-1 text-[14.5px]">{i.summary}</p>
                  <p className="mt-1 text-[12.5px] text-muted-foreground">
                    {i.occurrenceCount.toLocaleString("en-ZA")} {i.occurrenceCount === 1 ? "time" : "times"} ·
                    first {formatDateTime(i.firstSeenAt)} · last {formatDateTime(i.lastSeenAt)}
                    {i.company ? ` · ${i.company.name}` : ""}
                    {i.correlationId ? ` · request ${i.correlationId}` : ""}
                  </p>
                  {i.status === "resolved" ? (
                    <p className="mt-1 text-[12.5px] text-muted-foreground">
                      Resolved {i.resolvedAt ? formatDateTime(i.resolvedAt) : ""}
                      {i.resolutionNote ? `: ${i.resolutionNote}` : ""}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-none flex-col items-end gap-2">
                  <span
                    className={`text-xs font-medium ${i.alert?.status === "dead_letter" ? "text-danger" : "text-muted-foreground"}`}
                  >
                    {i.alert
                      ? `Alert: ${ALERT_STATUS_LABELS[i.alert.status]}${i.alert.status === "failed" ? ` (try ${i.alert.attempts} of 8)` : ""}`
                      : "Below the alert threshold"}
                  </span>
                  {i.status !== "resolved" ? (
                    <div className="flex gap-1">
                      {i.alert?.status === "dead_letter" ? (
                        <button
                          type="button"
                          className={rowButton}
                          disabled={busy}
                          onClick={() =>
                            void act(
                              (t) => retryIncidentAlert(i.id, { accessToken: t }),
                              "The alert will be sent again.",
                            )
                          }
                        >
                          Send again
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={rowButton}
                        aria-expanded={resolving === i.id}
                        onClick={() => setResolving(resolving === i.id ? null : i.id)}
                      >
                        Resolve
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
              {resolving === i.id ? (
                <ResolveForm
                  incident={i}
                  busy={busy}
                  onCancel={() => setResolving(null)}
                  onResolve={(note) =>
                    void act((t) => resolveIncident(i.id, note, { accessToken: t }), "Incident resolved.")
                  }
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
