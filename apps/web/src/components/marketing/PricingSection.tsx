import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { motion, useInView } from "motion/react";
import { Check, Star } from "lucide-react";
import type { PublicPlan } from "@owentech/shared";
import { fetchPublicPlans } from "../../lib/api";
import { formatRand, salesContactUrl } from "../../lib/money";
import { onDeepButton, secondaryButton } from "../buttons";
import { EASE_OUT } from "../ui/motion";
import { useCountUp } from "../ui/useCountUp";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { LoadingState } from "../ui/LumaSpin";

/**
 * What each plan includes, in words (PRD §10 package differentiation). Prices, seats and AI allowances are
 * NOT written here: they come from plan_catalog through GET /plans, so changing a price needs no deploy.
 */
const PLAN_COPY: Record<string, { tagline: string; features: string[] }> = {
  essential: {
    tagline: "For small teams that want reliable HR answers and one place to ask HR.",
    features: [
      "HR assistant with answers cited from your own policies",
      "Private knowledge base for handbooks and policies",
      "Employee HR request portal and ticket queue",
      "Email notifications and HR operations dashboard",
    ],
  },
  professional: {
    tagline: "For growing companies that want HR workflows, not just answers.",
    features: [
      "Everything in Essential",
      "Guided employee onboarding workflows",
      "Leave-request routing with human HR approval",
      "Departments, locations, assignment and priority rules",
      "HR workload and resolution analytics",
    ],
  },
  business: {
    tagline: "For multi-branch operations with stricter controls.",
    features: [
      "Everything in Professional",
      "Multi-branch operations and advanced role controls",
      "Document acknowledgement workflows",
      "Manager assistant and configurable workflows",
      "Expanded reporting and integration options",
    ],
  },
};

/** The highlighted card: the middle tier, as in the PRD's positioning. */
const FEATURED = "professional";

type LoadState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; plans: PublicPlan[] };

/** Desktop layout (three columns side by side), where the side cards lean in toward the featured one. */
const DESKTOP = "(min-width: 1024px)";

/**
 * The price counts up when the card scrolls into view. Screen readers get the exact catalogue price once; the
 * moving number is hidden from them, and once it lands only the exact price remains.
 */
function Price({ decimal, start }: { decimal: string; start: boolean }) {
  const exact = formatRand(decimal);
  const target = Math.round(Number(decimal));
  const shown = useCountUp(target, { start, delay: 0.5 });
  if (Math.round(shown) >= target) return <>{exact}</>;
  return (
    <>
      <span className="sr-only">{exact}</span>
      <span aria-hidden="true">{formatRand(String(Math.round(shown)))}</span>
    </>
  );
}

/**
 * One plan, laid out like the "Pricing" component from 21st (recommended card raised in the middle, the others
 * slightly smaller and leaning in on desktop, price counting up, features, divider, button, small print),
 * in the Fernly theme: the featured plan is the deep-green hero card, the others are light cards.
 */
function PlanCard({
  plan,
  index,
  count,
  desktop,
}: {
  plan: PublicPlan;
  index: number;
  count: number;
  desktop: boolean;
}) {
  const copy = PLAN_COPY[plan.code];
  const featured = plan.code === FEATURED;
  const contact = salesContactUrl();
  const ref = useRef<HTMLLIElement>(null);
  const inView = useInView(ref, { once: true, margin: "-60px" });
  const first = index === 0;
  const last = index === count - 1 && count > 1;
  const lean = desktop && !featured && (first || last);
  return (
    <motion.li
      ref={ref}
      initial={{ y: 50, opacity: 0 }}
      animate={
        inView
          ? {
              y: desktop && featured ? -20 : 0,
              opacity: 1,
              x: lean ? (first ? 30 : -30) : 0,
              scale: lean ? 0.94 : 1,
            }
          : undefined
      }
      transition={{
        type: "spring",
        stiffness: 100,
        damping: 30,
        delay: 0.2 + index * 0.08,
        opacity: { duration: 0.5, delay: index * 0.08 },
      }}
      className={`relative flex min-w-0 flex-col rounded-[22px] p-6 text-center sm:p-7 ${
        featured ? "z-10 fy-hero pt-11 sm:pt-11" : "z-0 bg-card text-foreground shadow-card lg:mt-5"
      } ${first ? "origin-right" : last ? "origin-left" : ""}`}
    >
      {featured ? (
        <span className="absolute top-0 right-0 z-[2] inline-flex items-center gap-1 rounded-tr-[22px] rounded-bl-[14px] bg-on-deep px-3 py-1 text-[12.5px] font-semibold text-on-deep-ink">
          <Star aria-hidden="true" className="size-3.5 fill-current" />
          {/* Not "Most popular": there are no customers yet, so that would be an invented claim. */}
          Recommended
        </span>
      ) : null}

      <h3
        className={`relative z-[1] text-[13.5px] font-semibold tracking-[0.08em] uppercase ${
          featured ? "text-on-deep-accent" : "text-muted-foreground"
        }`}
      >
        {plan.name}
      </h3>

      <p className="relative z-[1] mt-5 flex items-baseline justify-center gap-1.5">
        <span className="text-[44px] leading-none font-semibold tracking-[-0.04em] tabular-nums sm:text-[48px]">
          <Price decimal={plan.monthlyFeeZar} start={inView} />
        </span>
        <span className={`text-sm font-semibold ${featured ? "text-white/75" : "text-muted-foreground"}`}>
          / month
        </span>
      </p>
      <p
        className={`relative z-[1] mt-1 text-[12.5px] ${featured ? "text-white/75" : "text-muted-foreground"}`}
      >
        billed monthly, per company
      </p>
      <p
        className={`relative z-[1] mt-3 text-[13.5px] font-medium ${featured ? "text-on-deep-accent" : "text-brand-text"}`}
      >
        {plan.employeeSeatCap !== null
          ? `Up to ${plan.employeeSeatCap.toLocaleString("en-US")} employees · `
          : ""}
        {plan.monthlyAiUnitAllowance.toLocaleString("en-US")} AI interactions a month
      </p>

      <ul className="relative z-[1] mt-6 grid gap-3 text-left">
        {(copy?.features ?? []).map((f) => (
          <li key={f} className="flex gap-3 text-[14.5px] leading-[1.45]">
            <span
              aria-hidden="true"
              className={`mt-px grid size-5 flex-none place-items-center rounded-full ${
                featured ? "bg-white/15" : "bg-brand-soft text-brand-text"
              }`}
            >
              <Check className="size-3.5" strokeWidth={2.6} />
            </span>
            {f}
          </li>
        ))}
      </ul>

      <div className="relative z-[1] mt-auto pt-6">
        <hr className={`mb-5 border-0 border-t ${featured ? "border-white/20" : "border-border"}`} />
        {contact ? (
          <a href={contact} className={`${featured ? onDeepButton : secondaryButton} w-full`}>
            Talk to us about {plan.name}
          </a>
        ) : null}
        {copy ? (
          <p
            className={`mt-5 text-[13px] text-pretty ${featured ? "text-white/75" : "text-muted-foreground"}`}
          >
            {copy.tagline}
          </p>
        ) : null}
        {plan.onboardingFeeZar ? (
          <p className={`mt-1.5 text-[12.5px] ${featured ? "text-white/75" : "text-muted-foreground"}`}>
            Once-off onboarding {formatRand(plan.onboardingFeeZar)}
          </p>
        ) : null}
      </div>
    </motion.li>
  );
}

/** Pricing cards for the landing and /pricing pages. Loads the live price list from the API. */
export function PricingSection({ headingLevel = 2 }: { headingLevel?: 1 | 2 }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const contact = salesContactUrl();
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const desktop = useMediaQuery(DESKTOP);

  useEffect(() => {
    const controller = new AbortController();
    fetchPublicPlans(controller.signal)
      .then((res) => setState({ kind: "ready", plans: res.plans }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("Price list failed to load", err);
        setState({ kind: "error" });
      });
    return () => controller.abort();
  }, [attempt]);

  const draft = state.kind === "ready" && state.plans.some((p) => p.status === "draft");

  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="scroll-mt-28">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: "-80px" }}
        transition={{ duration: 0.7, ease: EASE_OUT }}
        className="mx-auto max-w-2xl text-center"
      >
        <p className="text-[13px] font-semibold tracking-[0.06em] text-brand-text uppercase">Pricing</p>
        <Heading
          id="pricing-heading"
          className="mt-2 text-[32px] leading-[1.1] font-semibold tracking-[-0.035em] text-balance sm:text-[40px]"
        >
          One monthly price per company
        </Heading>
        <p className="mt-3 text-pretty text-muted-foreground">
          Every plan includes the source-cited HR assistant, a private knowledge base and secure company
          workspaces. Choose by team size and how much your people will use it.
        </p>
      </motion.div>

      {state.kind === "loading" ? <LoadingState label="Loading prices…" className="mt-10 py-4" /> : null}

      {state.kind === "error" ? (
        <div
          role="alert"
          className="mx-auto mt-10 max-w-md rounded-[20px] bg-card p-6 text-center shadow-card"
        >
          <p className="font-medium">We couldn’t load the price list</p>
          <p className="mt-1 text-sm text-muted-foreground">Check your connection and try again.</p>
          <button
            type="button"
            className={`${secondaryButton} mt-4`}
            onClick={() => {
              setState({ kind: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : null}

      {state.kind === "ready" ? (
        <>
          <ul className="mt-12 grid items-start gap-4 lg:grid-cols-3">
            {state.plans.map((p, i) => (
              <PlanCard key={p.code} plan={p} index={i} count={state.plans.length} desktop={desktop} />
            ))}
          </ul>

          <div className="fy-swirl mt-4 flex flex-wrap items-center justify-between gap-5 rounded-[22px] p-6 sm:p-7">
            <div className="max-w-xl">
              <h3 className="text-[20px] font-semibold tracking-[-0.02em]">Enterprise</h3>
              <p className="mt-1.5 text-[14.5px] text-on-deep-muted">
                Contracted seats and usage, single sign-on, custom workflows and integrations, and negotiated
                support. Priced to your scope.
              </p>
            </div>
            {contact ? (
              <a href={contact} className={onDeepButton}>
                Talk to us
              </a>
            ) : null}
          </div>

          <p className="mt-5 text-center text-[13px] text-pretty text-muted-foreground">
            Prices in South African rand per company per month.
            {draft ? " Launch pricing — confirmed in your proposal." : ""} An AI interaction is a typical
            question and answer; longer or more complex ones can count as more than one.{" "}
            <Link
              to="/sign-in"
              className="fy-focus rounded font-medium text-brand-text underline-offset-4 hover:underline"
            >
              Already a customer? Sign in
            </Link>
          </p>
        </>
      ) : null}
    </section>
  );
}
