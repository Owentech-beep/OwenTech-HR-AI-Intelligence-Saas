import { useEffect, useId, useState, type FormEvent } from "react";
import {
  COST_GUARDRAIL_PERCENT,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_LABELS,
  type PlatformCompanyUsage,
  type PlatformHealthResponse,
  type PlatformUsageResponse,
  type PublicPlan,
  type SubscriptionStatus,
  type UsageBlock,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { primaryButton, rowButton, rowDangerButton, secondaryButton } from "../components/buttons";
import { Card, CardTitle } from "../components/ui/Card";
import { PageHeader } from "../components/ui/PageHeader";
import { StatCard } from "../components/ui/StatCard";
import { ApiError, fetchPublicPlans } from "../lib/api";
import {
  addUsageBlock,
  fetchPlatformHealth,
  fetchPlatformUsage,
  formatDay,
  formatMonth,
  formatRand,
  formatUnits,
  listUsageBlocks,
  setSubscription,
  voidUsageBlock,
} from "../lib/usage";
import { useWorkspace } from "../workspace/WorkspaceContext";
import { IncidentsCard } from "../components/platform/IncidentsCard";

const inputClass =
  "mt-1 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-foreground focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none aria-invalid:border-danger";

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Something went wrong. Try again.";
}

/** Change a company's plan and overrides, and manage this month's paid usage blocks. */
function ManageCompany({
  company,
  plans,
  onChanged,
  onClose,
}: {
  company: PlatformCompanyUsage;
  plans: PublicPlan[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const { getAccessToken } = useAuth();
  const ids = {
    plan: useId(),
    status: useId(),
    seats: useId(),
    units: useId(),
    blocks: useId(),
    note: useId(),
  };
  const [planKey, setPlanKey] = useState(
    company.plan
      ? `${company.plan.code}:${company.plan.version}`
      : plans[0]
        ? `${plans[0].code}:${plans[0].version}`
        : "",
  );
  const [status, setStatus] = useState<SubscriptionStatus>(company.plan?.subscriptionStatus ?? "trial");
  const [seats, setSeats] = useState("");
  const [units, setUnits] = useState("");
  const [blocks, setBlocks] = useState("1");
  const [note, setNote] = useState("");
  const [list, setList] = useState<UsageBlock[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    void (async () => {
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) return;
        const b = await listUsageBlocks(company.companyId, { accessToken, signal: ac.signal });
        if (!ac.signal.aborted) setList(b);
      } catch {
        if (!ac.signal.aborted) setList([]);
      }
    })();
    return () => ac.abort();
  }, [getAccessToken, company.companyId, refresh]);

  async function run(fn: (accessToken: string) => Promise<void>, ok: string) {
    setBusy(true);
    setMessage(null);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new Error("No session");
      await fn(accessToken);
      setMessage({ tone: "success", text: ok });
      setRefresh((n) => n + 1);
      onChanged();
    } catch (err) {
      setMessage({ tone: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const toLimit = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.floor(Number(v))));
  const invalidNumber = (v: string) => v.trim() !== "" && !/^\d+$/.test(v.trim());

  function savePlan(e: FormEvent) {
    e.preventDefault();
    const [code, version] = planKey.split(":");
    if (!code || !version || invalidNumber(seats) || invalidNumber(units)) return;
    void run(
      (accessToken) =>
        setSubscription(
          company.companyId,
          {
            planCode: code,
            planVersion: Number(version),
            status,
            seatOverride: toLimit(seats),
            unitOverride: toLimit(units),
          },
          { accessToken },
        ),
      "Plan saved.",
    );
  }

  function addBlocks(e: FormEvent) {
    e.preventDefault();
    const n = Number(blocks);
    if (!Number.isInteger(n) || n < 1 || n > 20) return;
    void run(async (accessToken) => {
      await addUsageBlock(
        company.companyId,
        { blocks: n, ...(note.trim() ? { note: note.trim() } : {}) },
        { accessToken },
      );
      setNote("");
    }, "Extra units added for this month.");
  }

  return (
    <Card className="xl:col-span-12" labelledBy="manage-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle id="manage-heading">Manage {company.name}</CardTitle>
          <p className="mt-1 text-[13px] text-muted-foreground">Every change is recorded in the audit log.</p>
        </div>
        <button type="button" className={secondaryButton} onClick={onClose}>
          Close
        </button>
      </div>

      {message ? (
        <div className="mt-3">
          <Notice tone={message.tone} title={message.text} assertive={message.tone === "error"} />
        </div>
      ) : null}

      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <form onSubmit={savePlan} className="space-y-3">
          <h3 className="font-medium">Plan</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label htmlFor={ids.plan} className="text-sm font-medium">
              Plan
              <select
                id={ids.plan}
                className={inputClass}
                value={planKey}
                onChange={(e) => setPlanKey(e.target.value)}
              >
                {plans.map((p) => (
                  <option key={`${p.code}:${p.version}`} value={`${p.code}:${p.version}`}>
                    {p.name} v{p.version} — {formatRand(p.monthlyFeeZar)}/month
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={ids.status} className="text-sm font-medium">
              Status
              <select
                id={ids.status}
                className={inputClass}
                value={status}
                onChange={(e) => setStatus(e.target.value as SubscriptionStatus)}
              >
                {SUBSCRIPTION_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {SUBSCRIPTION_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={ids.seats} className="text-sm font-medium">
              Seat limit override
              <input
                id={ids.seats}
                inputMode="numeric"
                className={inputClass}
                placeholder="Plan’s limit"
                value={seats}
                aria-invalid={invalidNumber(seats)}
                onChange={(e) => setSeats(e.target.value)}
              />
            </label>
            <label htmlFor={ids.units} className="text-sm font-medium">
              Monthly units override
              <input
                id={ids.units}
                inputMode="numeric"
                className={inputClass}
                placeholder="Plan’s allowance"
                value={units}
                aria-invalid={invalidNumber(units)}
                onChange={(e) => setUnits(e.target.value)}
              />
            </label>
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            Leave an override empty to use the plan’s value. Saving replaces any earlier override.
          </p>
          <button type="submit" className={primaryButton} disabled={busy || !planKey}>
            Save plan
          </button>
        </form>

        <div className="space-y-3">
          <h3 className="font-medium">Extra units this month</h3>
          <form
            onSubmit={addBlocks}
            className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-end"
          >
            <label htmlFor={ids.blocks} className="text-sm font-medium">
              Blocks (1–20)
              <input
                id={ids.blocks}
                type="number"
                min={1}
                max={20}
                className={inputClass}
                value={blocks}
                onChange={(e) => setBlocks(e.target.value)}
              />
            </label>
            <label htmlFor={ids.note} className="text-sm font-medium">
              Note (invoice or PO number)
              <input
                id={ids.note}
                maxLength={200}
                className={inputClass}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <button type="submit" className={primaryButton} disabled={busy}>
              Add
            </button>
          </form>
          <p className="text-[12.5px] text-muted-foreground">
            Each block adds the plan’s block size at the plan’s price. Invoice the customer outside the app.
          </p>
          {list === null ? (
            <p className="text-sm text-muted-foreground">Loading blocks…</p>
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">No blocks yet.</p>
          ) : (
            <ul className="divide-y divide-border text-[13.5px]">
              {list.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className={b.status === "void" ? "text-muted-foreground line-through" : ""}>
                    {b.units.toLocaleString("en-ZA")} units · {formatRand(b.priceZar)} ·{" "}
                    {formatMonth(b.periodStart)}
                    {b.note ? ` · ${b.note}` : ""}
                  </span>
                  {b.status === "active" ? (
                    <button
                      type="button"
                      className={rowDangerButton}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          (accessToken) => voidUsageBlock(company.companyId, b.id, { accessToken }),
                          "Block removed.",
                        )
                      }
                    >
                      Remove
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Removed</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

function HealthCard({ health }: { health: PlatformHealthResponse | null }) {
  const j = health?.jobs;
  const a = health?.alerts;
  const mins = (sec: number | null) => (sec === null ? "—" : `${Math.round(sec / 60)} min`);
  const jobRows: [string, string][] = j
    ? [
        ["Queued jobs", String(j.queued)],
        ["Running", String(j.running)],
        ["Failed (24 h)", String(j.failedLast24h)],
        ["Dead-lettered (24 h)", String(j.deadLast24h)],
        ["Oldest waiting", mins(j.oldestQueuedSeconds)],
        ["Last job finished", j.lastFinishedAt ? formatDay(j.lastFinishedAt) : "—"],
      ]
    : [];
  const alertRows: [string, string][] = a
    ? [
        ["Open incidents", String(a.openIncidents)],
        ["Alerts waiting", String(a.pending + a.retrying)],
        ["Not delivered", String(a.deadLetter)],
        ["Oldest waiting", mins(a.oldestPendingSeconds)],
        ["Last alert sent", a.lastSentAt ? formatDay(a.lastSentAt) : "—"],
      ]
    : [];
  const list = (rows: [string, string][]) => (
    <dl className="mt-2 space-y-1.5 text-[13.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <Card className="xl:col-span-4" labelledBy="health-heading">
      <CardTitle id="health-heading">System health</CardTitle>
      {!j ? (
        <p className="mt-3 text-sm text-muted-foreground">Not available right now.</p>
      ) : (
        <>
          <h3 className="mt-3 text-[13px] font-medium">Background jobs</h3>
          {list(jobRows)}
          <h3 className="mt-4 text-[13px] font-medium">Incident alerts</h3>
          {a && !a.configured ? (
            <p className="mt-2 rounded-[12px] bg-warning-soft px-3 py-2 text-[12.5px] text-warning">
              Alerts aren’t set up: they wait here until the n8n webhook settings are added (see
              n8n/README.md).
            </p>
          ) : null}
          {list(alertRows)}
          {a && a.deadLetter > 0 ? (
            <p className="mt-2 text-[12.5px] font-medium text-danger">
              {a.deadLetter} {a.deadLetter === 1 ? "alert" : "alerts"} couldn’t be delivered: see Incidents
              below.
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

/**
 * OwenTech operations dashboard (M7, PRD §5.6): every company's plan, seats, AI units and estimated provider
 * cost, as totals only. No conversations, documents, requests or member names.
 */
export function PlatformPage() {
  const { state } = useWorkspace();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<
    { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; usage: PlatformUsageResponse }
  >({ kind: "loading" });
  const [health, setHealth] = useState<PlatformHealthResponse | null>(null);
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const isPlatformAdmin = state.kind === "ready" && state.me.isPlatformAdmin;

  useEffect(() => {
    if (!isPlatformAdmin) return;
    const ac = new AbortController();
    void (async () => {
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) throw new Error("No session");
        const [usage, h, p] = await Promise.all([
          fetchPlatformUsage({ accessToken, signal: ac.signal }),
          fetchPlatformHealth({ accessToken, signal: ac.signal }).catch(() => null),
          fetchPublicPlans(ac.signal).catch(() => null),
        ]);
        if (ac.signal.aborted) return;
        setData({ kind: "ready", usage });
        setHealth(h);
        if (p) setPlans(p.plans);
      } catch (err) {
        if (!ac.signal.aborted) setData({ kind: "error", message: errorText(err) });
      }
    })();
    return () => ac.abort();
  }, [getAccessToken, isPlatformAdmin, reload]);

  if (state.kind === "ready" && !isPlatformAdmin) {
    return (
      <>
        <PageHeader id="h-platform" title="Platform" />
        <Notice tone="info" title="This page is for the OwenTech team" assertive={false}>
          Your account doesn’t have access to it.
        </Notice>
      </>
    );
  }
  if (data.kind === "loading") {
    return (
      <p role="status" className="py-12 text-center text-muted-foreground">
        Loading the platform overview…
      </p>
    );
  }
  if (data.kind === "error") {
    return (
      <div className="space-y-4">
        <PageHeader id="h-platform" title="Platform" />
        <Notice tone="error" title="We couldn’t load the platform overview">
          {data.message}
        </Notice>
        <button type="button" className={secondaryButton} onClick={() => setReload((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }

  const { usage } = data;
  const t = usage.totals;
  const flagged = usage.companies.filter((c) => c.overGuardrail || c.units.level !== "ok").length;
  const company = usage.companies.find((c) => c.companyId === selected) ?? null;

  return (
    <>
      <PageHeader
        id="h-platform"
        title="Platform"
        description={`All companies · ${formatMonth(usage.periodStart)} · totals only, never conversations or documents`}
      />
      <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
        <dl className="grid grid-cols-2 gap-3 sm:gap-4 xl:col-span-8">
          <StatCard tone="dark" label="Companies" value={t.companies} hint={`${t.seats} people in total`} />
          <StatCard
            label="AI units this month"
            value={Math.round(Number(t.units))}
            hint="Across every company"
          />
          <StatCard
            label="AI cost this month (R)"
            value={Math.round(Number(t.costZar))}
            hint={`${formatRand(t.costZar)} of ${formatRand(t.monthlyFeesZar)} in monthly fees`}
          />
          <StatCard
            tone={flagged > 0 ? "alert" : "light"}
            label="Need a look"
            value={flagged}
            hint={
              flagged > 0
                ? `Over 80% of units or ${COST_GUARDRAIL_PERCENT}% cost guardrail`
                : "All within limits"
            }
          />
        </dl>
        <HealthCard health={health} />

        <Card className="xl:col-span-12" labelledBy="companies-heading">
          <CardTitle id="companies-heading">Companies</CardTitle>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[56rem] text-[13.5px]">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Company
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Plan
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Seats
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    AI units
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Est. AI cost
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Cost of fee
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {usage.companies.map((c) => (
                  <tr key={c.companyId}>
                    <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                      {c.name}
                      {c.companyStatus !== "active" ? (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          ({c.companyStatus})
                        </span>
                      ) : null}
                    </th>
                    <td className="py-2.5 pr-3">
                      {c.plan ? (
                        <>
                          {c.plan.name} · {SUBSCRIPTION_STATUS_LABELS[c.plan.subscriptionStatus]}
                          {c.hasOverrides ? (
                            <span className="ml-1 text-xs text-muted-foreground">(custom limits)</span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-danger">No plan</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">
                      {c.seats.members}
                      {c.seats.cap !== null ? ` / ${c.seats.cap}` : ""}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">
                      <span className={c.units.level === "ok" ? "" : "font-medium text-danger"}>
                        {formatUnits(c.units.used)} / {c.units.total.toLocaleString("en-ZA")} (
                        {c.units.percent}%)
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{formatRand(c.costZar)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">
                      {c.costPercentOfFee === null ? (
                        "—"
                      ) : (
                        <span className={c.overGuardrail ? "font-medium text-danger" : ""}>
                          {c.costPercentOfFee}%{c.overGuardrail ? " · over guardrail" : ""}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        className={rowButton}
                        aria-expanded={selected === c.companyId}
                        onClick={() => setSelected(selected === c.companyId ? null : c.companyId)}
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <IncidentsCard onChanged={() => setReload((n) => n + 1)} />

        {company ? (
          <ManageCompany
            key={company.companyId}
            company={company}
            plans={plans}
            onChanged={() => setReload((n) => n + 1)}
            onClose={() => setSelected(null)}
          />
        ) : null}
      </div>
    </>
  );
}
