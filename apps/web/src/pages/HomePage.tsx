import { useEffect, useState } from "react";
import { Link } from "react-router";
import { motion } from "motion/react";
import { ArrowUpRight, BookOpenText, Inbox, MessagesSquare, ShieldCheck } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { chipButton, onDeepButton, secondaryButton } from "../components/buttons";
import { Card, CardTitle } from "../components/ui/Card";
import { Gauge } from "../components/ui/Gauge";
import { PageHeader } from "../components/ui/PageHeader";
import { StatCard } from "../components/ui/StatCard";
import { cardVariants } from "../components/ui/motion";
import { listDocuments } from "../lib/api";
import type { UsageLevel } from "@owentech/shared";
import { groupDocuments, summarise, type KnowledgeSummary } from "../lib/knowledge";
import { LEVEL_COPY, fetchEntitlements } from "../lib/usage";
import { ROLE_LABEL } from "../lib/roles";
import { canShow, useWorkspace } from "../workspace/WorkspaceContext";

/** Greeting by the time of day in South Africa (the product's home timezone). */
export function greeting(now: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-ZA", {
      hour: "numeric",
      hourCycle: "h23",
      timeZone: "Africa/Johannesburg",
    }).format(now),
  );
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

type DocsState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; summary: KnowledgeSummary };

/** Knowledge-base numbers for admins and HR managers. */
function KnowledgeOverview() {
  const { getAccessToken } = useAuth();
  const [state, setState] = useState<DocsState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) throw new Error("No session");
        const res = await listDocuments({ accessToken, signal: controller.signal });
        if (!controller.signal.aborted)
          setState({ kind: "ready", summary: summarise(groupDocuments(res.documents)) });
      } catch {
        if (!controller.signal.aborted) setState({ kind: "error" });
      }
    })();
    return () => controller.abort();
  }, [getAccessToken]);

  if (state.kind === "loading") {
    return (
      <p role="status" className="text-muted-foreground xl:col-span-12">
        Loading your knowledge base…
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="xl:col-span-12">
        <Notice tone="warning" title="We couldn’t load your documents summary" assertive={false}>
          <Link to="/documents" className="font-medium underline underline-offset-2">
            Open Documents
          </Link>{" "}
          to see them.
        </Notice>
      </div>
    );
  }

  const s = state.summary;
  const total = s.live + s.inProgress + s.needsAttention;
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:gap-4 xl:col-span-8 xl:grid-cols-2">
        <StatCard
          tone="dark"
          label="Documents in use"
          value={s.live}
          hint="The assistant can answer from these"
          to="/documents"
          linkLabel="Open documents"
        />
        <StatCard label="Processing" value={s.inProgress} hint="Being checked and split into sections" />
        <StatCard
          tone={s.needsAttention > 0 ? "alert" : "light"}
          label="Needs attention"
          value={s.needsAttention}
          hint={s.needsAttention > 0 ? "Open Documents to see why" : "Nothing failed"}
        />
        <StatCard label="Sections" value={s.sections} hint="Searchable passages in documents in use" />
      </dl>
      <Card className="flex flex-col xl:col-span-4" labelledBy="readiness-heading">
        <CardTitle id="readiness-heading">Knowledge base</CardTitle>
        {total === 0 ? (
          <div className="flex flex-1 flex-col items-start justify-center gap-3 py-6">
            <p className="text-muted-foreground">
              No documents yet. Upload your employee handbook to give the assistant something to answer from.
            </p>
            <Link to="/documents" className={secondaryButton}>
              Upload a document
            </Link>
          </div>
        ) : (
          <>
            <Gauge
              headline={`${Math.round((s.live / total) * 100)}%`}
              caption="Ready to answer from"
              segments={[
                { key: "live", label: "In use", value: s.live, look: "solid" },
                { key: "processing", label: "Processing", value: s.inProgress, look: "strong" },
                { key: "attention", label: "Needs attention", value: s.needsAttention, look: "hatch" },
              ]}
            />
            <ul className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
              <li className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-4 rounded-full bg-brand-700" />
                In use ({s.live})
              </li>
              <li className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-4 rounded-full bg-brand-strong" />
                Processing ({s.inProgress})
              </li>
              <li className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="fy-hatch size-4 rounded-full" />
                Needs attention ({s.needsAttention})
              </li>
            </ul>
          </>
        )}
      </Card>
    </>
  );
}

/** M7: admins and HR see a banner at 80% and 100% of the month's AI allowance. */
function AllowanceBanner() {
  const { getAccessToken } = useAuth();
  const [level, setLevel] = useState<UsageLevel>("ok");
  useEffect(() => {
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => (accessToken ? fetchEntitlements({ accessToken, signal: ac.signal }) : null))
      .then((e) => {
        if (e && !ac.signal.aborted) setLevel(e.level);
      })
      .catch(() => undefined); // a missing banner is fine; the Usage page shows the details
    return () => ac.abort();
  }, [getAccessToken]);
  const copy = LEVEL_COPY[level];
  if (!copy) return null;
  return (
    <div className="xl:col-span-12">
      <Notice tone={level === "exhausted" ? "error" : "warning"} title={copy.title} assertive={false}>
        {copy.body}{" "}
        <Link to="/usage" className="font-medium underline underline-offset-2">
          See usage
        </Link>
      </Notice>
    </div>
  );
}

/** Signed-in home: greeting, the two everyday actions, and (for admins/HR) the knowledge base at a glance. */
export function HomePage() {
  const { state, reload } = useWorkspace();
  const [now] = useState(() => new Date());

  if (state.kind === "loading") {
    return (
      <p role="status" className="py-12 text-center text-muted-foreground">
        Loading your workspace…
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="space-y-4">
        <Notice tone="error" title="We couldn’t load your workspace">
          Check your connection and try again.
        </Notice>
        <button type="button" className={secondaryButton} onClick={reload}>
          Try again
        </button>
      </div>
    );
  }

  const { me, active } = state;
  const firstName = me.user.fullName?.split(/\s+/)[0];
  const canManageDocs = canShow(state, "knowledge.read");

  return (
    <>
      <PageHeader
        id="h-home"
        title={`${greeting(now)}${firstName ? `, ${firstName}` : ""}`}
        description={
          active
            ? `${active.company.name} · ${ROLE_LABEL[active.role]}`
            : "Choose the company you’re working in to get started."
        }
      />

      {!active ? (
        <Notice
          tone="info"
          title={me.memberships.length === 0 ? "You haven’t been added to a company yet" : "Choose a company"}
          assertive={false}
        >
          {me.memberships.length === 0 ? (
            "Ask your HR team or company admin to invite you."
          ) : (
            <>
              You belong to more than one company.{" "}
              <Link to="/me" className="font-medium underline underline-offset-2">
                Choose one on your account page
              </Link>
              .
            </>
          )}
        </Notice>
      ) : (
        <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
          {canShow(state, "usage.read") ? <AllowanceBanner /> : null}
          <motion.section
            variants={cardVariants}
            aria-labelledby="ask-heading"
            className="fy-swirl flex min-h-[230px] flex-col rounded-[20px] p-[18px] sm:p-6 xl:col-span-7"
          >
            <span className="grid size-11 place-items-center rounded-[14px] bg-white/12">
              <MessagesSquare aria-hidden="true" className="size-5" />
            </span>
            <h2
              id="ask-heading"
              className="mt-5 max-w-md text-[26px] leading-[1.1] font-semibold tracking-[-0.03em]"
            >
              Ask the HR assistant
            </h2>
            <p className="mt-2 max-w-md text-[14.5px] text-on-deep-muted">
              Leave, working hours, benefits, onboarding — answered from your company’s documents, with the
              source.
            </p>
            <Link to="/assistant" className={`${onDeepButton} mt-auto w-fit`}>
              Open the assistant
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          </motion.section>

          <Card className="flex flex-col xl:col-span-5" labelledBy="request-heading" lift>
            <span className="grid size-11 place-items-center rounded-[14px] bg-brand-soft text-brand-text">
              <Inbox aria-hidden="true" className="size-5" />
            </span>
            <CardTitle id="request-heading">
              <span className="mt-5 block">Need a person?</span>
            </CardTitle>
            <p className="mt-1.5 text-[14.5px] text-muted-foreground">
              Raise an HR request for anything the documents don’t cover or that needs a decision.
            </p>
            <Link to="/requests" className={`${chipButton} mt-auto w-fit`}>
              HR requests
            </Link>
          </Card>

          {canManageDocs ? <KnowledgeOverview /> : null}

          <Card className="xl:col-span-12" labelledBy="good-to-know">
            <div className="flex flex-wrap items-start gap-4">
              <span className="grid size-11 flex-none place-items-center rounded-[14px] bg-brand-soft text-brand-text">
                <ShieldCheck aria-hidden="true" className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <CardTitle id="good-to-know">Good to know</CardTitle>
                <ul className="mt-2 grid gap-1.5 text-[14.5px] text-muted-foreground sm:grid-cols-3 sm:gap-4">
                  <li>The assistant answers from your company’s documents and shows its sources.</li>
                  <li>It never approves leave or makes other HR decisions — people do.</li>
                  <li>Please don’t share ID numbers, bank details or medical information in chat.</li>
                </ul>
              </div>
              {canManageDocs ? (
                <Link to="/documents" className={chipButton}>
                  <BookOpenText aria-hidden="true" className="size-[15px]" />
                  Documents
                </Link>
              ) : null}
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
