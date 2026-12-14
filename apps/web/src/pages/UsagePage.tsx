import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  ABSTAIN_REASON_LABELS,
  REQUEST_STATUS_LABELS_HR,
  SUBSCRIPTION_STATUS_LABELS,
  type CompanyUsageResponse,
  type RequestStatus,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { secondaryButton } from "../components/buttons";
import { Card, CardTitle } from "../components/ui/Card";
import { Gauge } from "../components/ui/Gauge";
import { PageHeader } from "../components/ui/PageHeader";
import { StatCard } from "../components/ui/StatCard";
import { UsageBars } from "../components/usage/UsageBars";
import {
  LEVEL_COPY,
  changeLabel,
  dailySeries,
  fetchCompanyDashboard,
  fetchCompanyUsage,
  formatDay,
  formatMonth,
  formatUnits,
} from "../lib/usage";

type Load<T> = { kind: "loading" } | { kind: "error" } | { kind: "ready"; data: T };

const OPEN_STATUSES: RequestStatus[] = ["open", "triaged", "in_progress", "waiting_for_employee"];

function useLoad<T>(
  load: (o: { accessToken: string; signal: AbortSignal }) => Promise<T>,
  key: number,
): Load<T> {
  const { getAccessToken } = useAuth();
  const [state, setState] = useState<Load<T>>({ kind: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    void (async () => {
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) throw new Error("No session");
        const data = await load({ accessToken, signal: ac.signal });
        if (!ac.signal.aborted) setState({ kind: "ready", data });
      } catch {
        if (!ac.signal.aborted) setState({ kind: "error" });
      }
    })();
    return () => ac.abort();
    // `load` is a module-level function; `key` forces a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getAccessToken, key]);
  return state;
}

function AllowanceCard({ usage }: { usage: CompanyUsageResponse }) {
  const u = usage.units;
  const used = Number(u.used);
  const left = Math.max(0, u.total - used);
  return (
    <Card className="flex flex-col xl:col-span-4" labelledBy="allowance-heading">
      <CardTitle id="allowance-heading">AI allowance</CardTitle>
      <p className="mt-1 text-[13px] text-muted-foreground">{formatMonth(usage.periodStart)}</p>
      <Gauge
        headline={`${Math.min(100, Math.round(u.percent))}%`}
        caption={`of ${u.total.toLocaleString("en-ZA")} units used`}
        segments={[
          {
            key: "used",
            label: "Used",
            value: Math.min(used, u.total),
            look: u.level === "ok" ? "solid" : "strong",
          },
          { key: "left", label: "Left", value: left, look: "track" },
        ]}
      />
      <ul className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
        <li className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-4 rounded-full ${u.level === "ok" ? "bg-brand-700" : "bg-brand-strong"}`}
          />
          Used ({formatUnits(u.used)})
        </li>
        <li className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="size-4 rounded-full bg-muted" />
          Left ({formatUnits(left)})
        </li>
      </ul>
      <p className="mt-4 text-[12.5px] text-pretty text-muted-foreground">
        {u.allowance.toLocaleString("en-ZA")} units in your plan
        {u.blockUnits > 0 ? ` + ${u.blockUnits.toLocaleString("en-ZA")} extra this month` : ""}. A typical
        answer uses about {formatUnits("0.15")} units; long or complex questions can use more.
      </p>
    </Card>
  );
}

function sumOf(map: Record<string, number>, keys: string[]) {
  return keys.reduce((n, k) => n + (map[k] ?? 0), 0);
}

/**
 * Company usage dashboard (M7, PRD §5.5) for company admins and HR managers: units against the allowance,
 * seats, documents, requests and what the assistant couldn't answer. Totals and safe labels only; no rand
 * cost (that is OwenTech's view).
 */
export function UsagePage() {
  const [reloadKey, setReloadKey] = useState(0);
  const usage = useLoad(fetchCompanyUsage, reloadKey);
  const dash = useLoad(fetchCompanyDashboard, reloadKey);
  const [today] = useState(() => new Date());

  if (usage.kind === "loading") {
    return (
      <p role="status" className="py-12 text-center text-muted-foreground">
        Loading usage…
      </p>
    );
  }
  if (usage.kind === "error") {
    return (
      <div className="space-y-4">
        <PageHeader id="h-usage" title="Usage" />
        <Notice tone="error" title="We couldn’t load your usage">
          Check your connection and try again.
        </Notice>
        <button type="button" className={secondaryButton} onClick={() => setReloadKey((k) => k + 1)}>
          Try again
        </button>
      </div>
    );
  }

  const u = usage.data;
  const level = LEVEL_COPY[u.units.level];
  const plan = u.plan
    ? `${u.plan.name} plan · ${SUBSCRIPTION_STATUS_LABELS[u.plan.subscriptionStatus]}`
    : "No plan yet — contact OwenTech";
  const d = dash.kind === "ready" ? dash.data : null;

  return (
    <>
      <PageHeader
        id="h-usage"
        title="Usage"
        description={`${plan} · ${formatMonth(u.periodStart)}, resets on ${formatDay(u.periodEnd)}`}
      />

      {level ? (
        <div className="mb-4">
          <Notice
            tone={u.units.level === "exhausted" ? "error" : "warning"}
            title={level.title}
            assertive={false}
          >
            {level.body}
          </Notice>
        </div>
      ) : null}

      <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
        <dl className="grid grid-cols-2 gap-3 sm:gap-4 xl:col-span-8">
          <StatCard
            tone="dark"
            label="Seats in use"
            value={u.seats.members}
            hint={
              u.seats.cap === null
                ? `${u.seats.pendingInvites} invitations pending`
                : `of ${u.seats.cap} · ${u.seats.pendingInvites} invitations pending`
            }
          />
          <StatCard
            label="Active this month"
            value={d?.activeUsers ?? 0}
            hint={d ? "People who asked the assistant or raised a request" : "Not available right now"}
          />
          <StatCard
            label="Documents in use"
            value={d?.documentsByStatus.active ?? 0}
            hint={
              d && (d.documentsByStatus.failed ?? 0) > 0
                ? `${d.documentsByStatus.failed} need attention`
                : "The assistant answers from these"
            }
            tone={d && (d.documentsByStatus.failed ?? 0) > 0 ? "alert" : "light"}
            to="/documents"
            linkLabel="Open documents"
          />
          <StatCard
            label="Open HR requests"
            value={d ? sumOf(d.requestsByStatus, OPEN_STATUSES) : 0}
            hint={d ? `${d.requestsCreated} raised this month` : "Not available right now"}
            to="/requests"
            linkLabel="Open HR requests"
          />
        </dl>

        <AllowanceCard usage={u} />

        {dash.kind === "error" ? (
          <div className="xl:col-span-12">
            <Notice tone="warning" title="Some of the dashboard couldn’t load" assertive={false}>
              Your allowance above is up to date.{" "}
              <button
                type="button"
                className="font-medium underline underline-offset-2"
                onClick={() => setReloadKey((k) => k + 1)}
              >
                Try again
              </button>
            </Notice>
          </div>
        ) : null}

        {d ? (
          <>
            <Card className="xl:col-span-8" labelledBy="daily-heading">
              <CardTitle id="daily-heading">AI units per day</CardTitle>
              <UsageBars
                label={`AI units per day, ${formatMonth(d.periodStart)}`}
                days={dailySeries(d.periodStart, d.unitsByDay, today)}
              />
            </Card>

            <Card className="xl:col-span-4" labelledBy="requests-heading">
              <CardTitle id="requests-heading">HR requests</CardTitle>
              <p className="mt-1 text-[13px] text-muted-foreground">
                {d.medianFirstResponseHours === null
                  ? "No responses in the last 90 days yet"
                  : `Typical first response: ${d.medianFirstResponseHours.toLocaleString("en-ZA")} hours (median, last 90 days)`}
              </p>
              <ul className="mt-4 space-y-2 text-[14px]">
                {(Object.keys(REQUEST_STATUS_LABELS_HR) as RequestStatus[]).map((s) => (
                  <li key={s} className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">{REQUEST_STATUS_LABELS_HR[s]}</span>
                    <span className="font-medium tabular-nums">{d.requestsByStatus[s] ?? 0}</span>
                  </li>
                ))}
              </ul>
            </Card>

            <Card className="xl:col-span-6" labelledBy="answers-heading">
              <CardTitle id="answers-heading">The assistant this month</CardTitle>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-[14px] sm:grid-cols-4">
                {[
                  ["Answered", d.answers.answered],
                  ["Passed to HR", d.answers.abstained],
                  ["Helpful", d.feedback.helpful],
                  ["Not helpful", d.feedback.notHelpful],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-[14px] bg-muted/60 p-3">
                    <dt className="text-[12.5px] text-muted-foreground">{k}</dt>
                    <dd className="mt-1 text-[22px] font-semibold tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
              <h3 className="mt-5 text-[14px] font-medium">Why questions went to HR</h3>
              {d.abstentionReasons.length === 0 ? (
                <p className="mt-1 text-[13.5px] text-muted-foreground">Nothing this month.</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-[13.5px]">
                  {d.abstentionReasons.slice(0, 5).map((a) => (
                    <li key={a.reason} className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{ABSTAIN_REASON_LABELS[a.reason]}</span>
                      <span className="font-medium tabular-nums">{a.count}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-[12.5px] text-muted-foreground">
                Questions the documents don’t cover are a sign of a gap worth adding to your handbook.
              </p>
            </Card>

            <Card className="xl:col-span-6" labelledBy="changes-heading">
              <CardTitle id="changes-heading">Recent changes</CardTitle>
              {d.recentChanges.length === 0 ? (
                <p className="mt-3 text-[13.5px] text-muted-foreground">No changes yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-border text-[13.5px]">
                  {d.recentChanges.map((c, i) => (
                    <li key={`${c.at}-${i}`} className="flex justify-between gap-3 py-2">
                      <span>{changeLabel(c.action)}</span>
                      <time className="flex-none text-muted-foreground" dateTime={c.at}>
                        {formatDay(c.at)}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
              <Link
                to="/documents"
                className="mt-3 inline-block text-[13px] font-medium underline underline-offset-2"
              >
                Manage documents
              </Link>
            </Card>
          </>
        ) : dash.kind === "loading" ? (
          <p role="status" className="text-muted-foreground xl:col-span-12">
            Loading the dashboard…
          </p>
        ) : null}
      </div>
    </>
  );
}
