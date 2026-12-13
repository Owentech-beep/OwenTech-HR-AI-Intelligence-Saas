import type { ReactNode } from "react";
import { motion } from "motion/react";
import { ChartNoAxesColumn, Clock, Inbox, MessagesSquare, type LucideIcon } from "lucide-react";
import { Card } from "../components/ui/Card";
import { PageHeader } from "../components/ui/PageHeader";
import { cardVariants, rowVariants } from "../components/ui/motion";

/* Wireframe previews in the Fernly style ("sketches"): shapes only, no made-up data. */

function Bone({ className = "" }: { className?: string }) {
  return <span className={`block rounded-full bg-border ${className}`} />;
}

function Block({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return <div className={`relative min-w-0 rounded-[14px] bg-card ${className}`}>{children}</div>;
}

function ChatSketch() {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Block className="ml-auto w-3/4 p-3">
        <Bone className="h-2.5 w-4/5" />
      </Block>
      <Block className="w-11/12 p-4">
        <Bone className="h-2.5 w-full" />
        <Bone className="mt-2.5 h-2.5 w-5/6" />
        <Bone className="mt-2.5 h-2.5 w-2/3" />
        <span className="mt-4 flex gap-2">
          <span className="h-6 w-28 rounded-full bg-brand-soft" />
          <span className="h-6 w-20 rounded-full bg-brand-soft" />
        </span>
      </Block>
      <Block className="ml-auto w-2/3 p-3">
        <Bone className="h-2.5 w-3/4" />
      </Block>
      <Block className="w-4/5 p-4 shadow-[inset_4px_0_0_var(--warning)]">
        <Bone className="h-2.5 w-full" />
        <Bone className="mt-2.5 h-2.5 w-1/2" />
        <span className="mt-4 block h-8 w-36 rounded-full fy-primary" />
      </Block>
      <div className="mt-auto flex items-center gap-2 rounded-full bg-card p-1.5 pl-4">
        <Bone className="h-2.5 flex-1" />
        <span className="size-9 rounded-full fy-primary" />
      </div>
    </div>
  );
}

function BoardSketch() {
  const cols = [3, 2, 2, 1];
  return (
    <div className="grid flex-1 grid-cols-2 gap-2.5 sm:grid-cols-4">
      {cols.map((n, ci) => (
        <div
          key={ci}
          className={`flex flex-col gap-2 rounded-[14px] p-2 shadow-[inset_0_0_0_1px_var(--border)] ${ci > 1 ? "hidden sm:flex" : ""}`}
        >
          <span className="flex items-center gap-1.5 px-1 pt-1">
            <span
              className={`size-2 rounded-full ${["bg-hatch", "bg-warning", "bg-info", "bg-brand-600"][ci]}`}
            />
            <Bone className="h-2 w-1/2" />
          </span>
          {Array.from({ length: n }, (_, i) => (
            <Block key={i} className="p-2.5">
              <span className="flex gap-1.5">
                <span className="h-4 w-12 rounded-full bg-brand-soft" />
                <span className="h-4 w-8 rounded-full bg-warning-soft" />
              </span>
              <Bone className="mt-2.5 h-2 w-full" />
              <Bone className="mt-1.5 h-2 w-2/3" />
              <span className="mt-3 block h-1.5 rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-brand-600"
                  style={{ width: `${[30, 60, 85][i % 3]}%` }}
                />
              </span>
            </Block>
          ))}
        </div>
      ))}
    </div>
  );
}

function UsageSketch() {
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Block key={i} className={`p-3 ${i === 0 ? "fy-hero" : ""}`}>
            <Bone className={`h-2 w-1/2 ${i === 0 ? "bg-white/35" : ""}`} />
            <Bone className={`mt-3 h-4 w-1/3 ${i === 0 ? "bg-white/70" : "bg-hatch"}`} />
          </Block>
        ))}
      </div>
      <div className="grid flex-1 gap-2.5 sm:grid-cols-3">
        <Block className="flex items-end gap-2 p-3 sm:col-span-2">
          {[60, 86, 74, 96, 95, 70, 85].map((v, i) => (
            <span
              key={i}
              className={`w-full rounded-full ${i < 4 ? ["bg-brand-700", "bg-brand-400", "bg-brand-strong", "bg-brand-700"][i] : "fy-hatch"}`}
              style={{ height: `${v}%`, minHeight: 32 }}
            />
          ))}
        </Block>
        <Block className="grid place-items-center p-3">
          <span
            className="aspect-square w-[min(70%,160px)] rounded-full [mask:radial-gradient(circle,transparent_54%,#000_55%)]"
            style={{
              background: "conic-gradient(var(--fy-700) 0 62%,var(--brand-strong) 0 80%,var(--border) 0)",
            }}
          />
        </Block>
      </div>
    </div>
  );
}

export type SoonArea = "assistant" | "requests" | "usage";

const AREAS: Record<
  SoonArea,
  { title: string; description: string; icon: LucideIcon; points: string[]; Sketch: () => ReactNode }
> = {
  assistant: {
    title: "HR assistant",
    description: "Ask HR questions in plain language and get answers from your company’s own documents.",
    icon: MessagesSquare,
    points: [
      "Short answers with the policy and section they come from",
      "Says plainly when your documents don’t cover a question, and points you to HR",
      "Your conversations are private to you",
      "Rate each answer so HR knows what to improve",
    ],
    Sketch: ChatSketch,
  },
  requests: {
    title: "HR requests",
    description: "Raise a request when you need a person, and follow it until it’s resolved.",
    icon: Inbox,
    points: [
      "Create a request from the assistant or on its own",
      "HR triages, assigns and resolves requests on a board",
      "Employees see only their own requests",
      "Email updates when something changes",
    ],
    Sketch: BoardSketch,
  },
  usage: {
    title: "Usage",
    description: "How much of your plan your company has used, and what people are asking about.",
    icon: ChartNoAxesColumn,
    points: [
      "AI usage against your plan, with a warning at 80% and 100%",
      "Request volumes and resolution times",
      "Questions your documents don’t answer yet",
    ],
    Sketch: UsageSketch,
  },
};

/** Placeholder for an area built in a later milestone: what it will do, and a wireframe of it. */
export function ComingSoonPage({ area }: { area: SoonArea }) {
  const a = AREAS[area];
  const Icon = a.icon;
  const Sketch = a.Sketch;
  return (
    <>
      <PageHeader title={a.title} description={a.description} id={`h-${area}`} />
      <div className="grid gap-4 xl:flex-1 xl:grid-cols-[minmax(300px,1fr)_minmax(0,2fr)]">
        <Card className="flex flex-col" labelledBy={`soon-${area}`}>
          <div className="fy-hero overflow-hidden rounded-[18px] p-5 sm:p-6">
            <div className="relative z-[1] flex items-center gap-2.5">
              <span className="grid size-10 flex-none place-items-center rounded-[12px] bg-white/15">
                <Icon aria-hidden="true" className="size-5" strokeWidth={1.9} />
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[12.5px] font-semibold">
                <Clock aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
                Coming soon
              </span>
            </div>
            <h2
              id={`soon-${area}`}
              className="relative z-[1] mt-4 text-[24px] leading-[1.15] font-semibold tracking-[-0.03em] sm:text-[28px]"
            >
              What this page will do
            </h2>
            <p className="relative z-[1] mt-2 text-[15px] text-white/80">
              We’re building it now. Here’s what to expect.
            </p>
          </div>
          <ul className="mt-5 grid gap-3.5">
            {a.points.map((pt, i) => (
              <motion.li
                key={pt}
                custom={i}
                variants={rowVariants}
                className="flex gap-3 text-[15.5px] leading-[1.5] font-medium"
              >
                <span aria-hidden="true" className="mt-[8px] size-2.5 flex-none rounded-full bg-brand-600" />
                {pt}
              </motion.li>
            ))}
          </ul>
        </Card>
        <motion.div
          variants={cardVariants}
          aria-hidden="true"
          className="relative flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-[20px] bg-card p-3 shadow-card sm:p-4"
        >
          <div className="pointer-events-none flex h-full flex-1 flex-col rounded-[16px] bg-muted p-2.5 opacity-90 select-none sm:p-3">
            <Sketch />
          </div>
        </motion.div>
      </div>
    </>
  );
}
