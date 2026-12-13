import { motion } from "motion/react";
import {
  BookOpenText,
  ChartNoAxesColumn,
  FileCheck2,
  Inbox,
  Lock,
  MessagesSquare,
  ShieldCheck,
  Upload,
  UserRoundCheck,
  type LucideIcon,
} from "lucide-react";
import { PricingSection } from "../components/marketing/PricingSection";
import { FaqItem } from "../components/ui/FaqItem";
import { MagneticLink } from "../components/ui/MagneticButton";
import { RiseTitle } from "../components/ui/PageHeader";
import { cardVariants, EASE_OUT, fadeUpVariants, pageVariants } from "../components/ui/motion";
import { salesContactUrl } from "../lib/money";

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: MessagesSquare,
    title: "HR assistant with sources",
    body: "Employees ask in plain language and get short answers that show exactly which policy they come from.",
  },
  {
    icon: BookOpenText,
    title: "Private knowledge base",
    body: "Upload handbooks and policies (PDF or Word). Each company’s documents stay in its own workspace.",
  },
  {
    icon: Inbox,
    title: "HR requests",
    body: "When the answer needs a person, employees raise a request and HR triages, assigns and resolves it.",
  },
  {
    icon: ChartNoAxesColumn,
    title: "Usage and insight",
    body: "See what people ask, what the documents don’t cover yet, and how much of your plan you’ve used.",
  },
];

const STEPS: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Upload,
    title: "Upload your policies",
    body: "HR adds the employee handbook, leave policy and other approved documents.",
  },
  {
    icon: MessagesSquare,
    title: "Employees ask",
    body: "The assistant answers only from those documents and cites the section it used.",
  },
  {
    icon: UserRoundCheck,
    title: "HR handles the rest",
    body: "Anything unclear, sensitive or needing a decision goes to a person, never to the AI.",
  },
];

const SAFETY: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: FileCheck2,
    title: "Cited or it doesn’t answer",
    body: "Every policy answer points to your document. If the documents don’t cover it, the assistant says so.",
  },
  {
    icon: ShieldCheck,
    title: "No HR decisions by AI",
    body: "It never decides on leave, discipline, pay or performance. People do.",
  },
  {
    icon: Lock,
    title: "Private by company",
    body: "Strict separation between companies, and employees’ conversations are private to them.",
  },
];

const FAQ: { q: string; a: string }[] = [
  {
    q: "Where do the assistant’s answers come from?",
    a: "Only from the documents your HR team uploads and marks active. Each answer shows its sources, and when the documents don’t cover a question the assistant says so and points the employee to HR.",
  },
  {
    q: "Can the assistant approve leave or make other HR decisions?",
    a: "No. It explains what your policies say. Approvals, discipline, pay and performance decisions always stay with people in your company.",
  },
  {
    q: "Who can see an employee’s questions?",
    a: "By default, only the employee. HR sees the requests employees choose to raise, not their private conversations.",
  },
  {
    q: "What should we not upload?",
    a: "Policies and guidance only. Please don’t upload ID documents, bank details, medical records, disciplinary files or performance reviews.",
  },
  {
    q: "Is this legal advice?",
    a: "No. The assistant gives information from your company’s documents. For legal questions, speak to a qualified professional.",
  },
];

/** Product illustration for the hero: an example exchange, clearly labelled as one. */
function ExampleChat() {
  return (
    <motion.div
      variants={cardVariants}
      className="fy-swirl relative flex min-h-[380px] flex-col justify-end gap-3 rounded-[26px] p-5 sm:p-7"
      aria-label="Example of the HR assistant answering a question"
      role="img"
    >
      <span className="absolute top-5 left-5 rounded-full bg-white/12 px-3 py-1 text-[12px] font-semibold tracking-[0.02em] text-on-deep-muted sm:top-7 sm:left-7">
        Example
      </span>
      <motion.p
        initial={{ opacity: 0, x: 18 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.7 }}
        className="ml-auto max-w-[85%] rounded-[18px] rounded-br-md bg-on-deep px-4 py-3 text-[14.5px] text-on-deep-ink"
      >
        How many days of annual leave do I get?
      </motion.p>
      <motion.div
        initial={{ opacity: 0, x: -18 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.6, ease: EASE_OUT, delay: 1.1 }}
        className="max-w-[92%] rounded-[18px] rounded-bl-md bg-white/10 px-4 py-3 text-[14.5px] leading-[1.5] backdrop-blur-sm"
      >
        Full-time employees earn <b className="font-semibold">15 working days</b> of paid annual leave a year,
        requested through the HR portal at least two weeks ahead.
        <span className="mt-3 flex flex-wrap gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-[12px] font-semibold">
            <BookOpenText className="size-3.5" />
            Leave policy · section 3.1
          </span>
        </span>
      </motion.div>
      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.6, delay: 1.5 }}
        className="text-[12.5px] text-on-deep-muted"
      >
        Not covered by your documents? The assistant says so and offers to raise an HR request.
      </motion.p>
    </motion.div>
  );
}

/** Public home page for signed-out visitors. */
export function LandingPage() {
  const contact = salesContactUrl();
  return (
    <motion.div variants={pageVariants} initial="hidden" animate="show" className="grid gap-[14px]">
      {/* Hero */}
      <section className="grid items-stretch gap-[14px] rounded-[26px] bg-muted p-3 sm:p-4 lg:grid-cols-[1.1fr_1fr]">
        <div className="flex flex-col justify-center px-3 py-8 sm:px-8 sm:py-12">
          <motion.p
            variants={fadeUpVariants}
            className="w-fit rounded-full bg-card px-3.5 py-1.5 text-[13px] font-semibold text-brand-text shadow-card"
          >
            HR operations for South African teams
          </motion.p>
          <RiseTitle
            text="HR answers your people can trust"
            className="mt-5 !text-[40px] sm:!text-[52px] xl:!text-[60px]"
          />
          <motion.p
            variants={fadeUpVariants}
            className="mt-4 max-w-xl text-[17px] text-pretty text-muted-foreground"
          >
            Give every employee fast, source-cited answers from your own HR policies, and a clear way to reach
            HR when a person is needed. Fewer repeat questions for HR, fewer guesses for everyone else.
          </motion.p>
          <motion.div variants={fadeUpVariants} className="mt-7 flex flex-wrap gap-3">
            <MagneticLink to="/pricing">See pricing</MagneticLink>
            <MagneticLink to="/sign-in" variant="ghost">
              Sign in
            </MagneticLink>
          </motion.div>
        </div>
        <ExampleChat />
      </section>

      {/* Features */}
      <section
        id="features"
        aria-labelledby="features-heading"
        className="scroll-mt-28 rounded-[26px] bg-muted px-3 py-10 sm:px-8 sm:py-14"
      >
        <div className="max-w-2xl">
          <p className="text-[13px] font-semibold tracking-[0.06em] text-brand-text uppercase">
            What you get
          </p>
          <h2
            id="features-heading"
            className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] text-balance sm:text-[38px]"
          >
            One calm place for HR questions and requests
          </h2>
        </div>
        <motion.ul
          initial="hidden"
          whileInView="show"
          viewport={{ once: true, margin: "-60px" }}
          transition={{ staggerChildren: 0.07 }}
          className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {FEATURES.map((f, i) => (
            <motion.li
              key={f.title}
              variants={cardVariants}
              whileHover={{ y: -4, transition: { duration: 0.45, ease: EASE_OUT } }}
              className={`flex flex-col rounded-[20px] p-5 ${i === 0 ? "fy-hero" : "bg-card shadow-card"}`}
            >
              <span
                className={`relative z-[1] grid size-11 place-items-center rounded-[14px] ${i === 0 ? "bg-white/15" : "bg-brand-soft text-brand-text"}`}
              >
                <f.icon aria-hidden="true" className="size-5" strokeWidth={1.9} />
              </span>
              <h3 className="relative z-[1] mt-5 text-[18px] font-semibold tracking-[-0.02em]">{f.title}</h3>
              <p
                className={`relative z-[1] mt-1.5 text-[14.5px] ${i === 0 ? "text-white/80" : "text-muted-foreground"}`}
              >
                {f.body}
              </p>
            </motion.li>
          ))}
        </motion.ul>
      </section>

      {/* How it works */}
      <section
        id="how-it-works"
        aria-labelledby="how-heading"
        className="scroll-mt-28 grid gap-[14px] lg:grid-cols-[1fr_2fr]"
      >
        <div className="flex flex-col justify-between gap-6 rounded-[26px] bg-muted p-6 sm:p-8">
          <div>
            <p className="text-[13px] font-semibold tracking-[0.06em] text-brand-text uppercase">
              How it works
            </p>
            <h2
              id="how-heading"
              className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] text-balance sm:text-[36px]"
            >
              Three steps to get going
            </h2>
            <p className="mt-3 text-pretty text-muted-foreground">
              We set up your company workspace, you invite your people, and your documents do the rest.
            </p>
          </div>
        </div>
        <ol className="grid gap-[14px] sm:grid-cols-3">
          {STEPS.map((s, i) => (
            <motion.li
              key={s.title}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-60px" }}
              transition={{ duration: 0.7, ease: EASE_OUT, delay: i * 0.08 }}
              className="flex flex-col rounded-[26px] bg-card p-6 shadow-card"
            >
              <span className="flex items-center justify-between">
                <span className="grid size-11 place-items-center rounded-[14px] bg-brand-soft text-brand-text">
                  <s.icon aria-hidden="true" className="size-5" strokeWidth={1.9} />
                </span>
                <span
                  aria-hidden="true"
                  className="text-[40px] leading-none font-semibold tracking-[-0.04em] text-border"
                >
                  {i + 1}
                </span>
              </span>
              <h3 className="mt-6 text-[18px] font-semibold tracking-[-0.02em]">
                <span className="sr-only">Step {i + 1}: </span>
                {s.title}
              </h3>
              <p className="mt-1.5 text-[14.5px] text-muted-foreground">{s.body}</p>
            </motion.li>
          ))}
        </ol>
      </section>

      {/* Safety */}
      <section
        aria-labelledby="safety-heading"
        className="fy-swirl rounded-[26px] px-6 py-10 sm:px-10 sm:py-14"
      >
        <div className="max-w-2xl">
          <p className="text-[13px] font-semibold tracking-[0.06em] text-on-deep-accent uppercase">
            Careful by design
          </p>
          <h2
            id="safety-heading"
            className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] text-balance sm:text-[38px]"
          >
            Built for HR, where a wrong answer matters
          </h2>
          <p className="mt-3 text-pretty text-on-deep-muted">
            Privacy and safety are part of how the product works, with the POPIA principles in mind — not an
            add-on.
          </p>
        </div>
        <ul className="mt-8 grid gap-4 md:grid-cols-3">
          {SAFETY.map((s) => (
            <li key={s.title} className="rounded-[20px] bg-white/8 p-5 backdrop-blur-sm">
              <s.icon aria-hidden="true" className="size-6 text-on-deep-accent" strokeWidth={1.8} />
              <h3 className="mt-4 text-[17px] font-semibold">{s.title}</h3>
              <p className="mt-1.5 text-[14.5px] text-on-deep-muted">{s.body}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* Pricing */}
      <div className="rounded-[26px] bg-muted px-3 py-10 sm:px-8 sm:py-14">
        <PricingSection />
      </div>

      {/* FAQ */}
      <section
        id="faq"
        aria-labelledby="faq-heading"
        className="scroll-mt-28 grid gap-6 rounded-[26px] bg-muted px-4 py-10 sm:px-8 sm:py-14 lg:grid-cols-[1fr_2fr]"
      >
        <div>
          <p className="text-[13px] font-semibold tracking-[0.06em] text-brand-text uppercase">FAQ</p>
          <h2
            id="faq-heading"
            className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] sm:text-[36px]"
          >
            Questions HR teams ask us
          </h2>
          {contact ? (
            <p className="mt-3 text-muted-foreground">
              Something else?{" "}
              <a
                href={contact}
                className="fy-focus rounded font-medium text-brand-text underline-offset-4 hover:underline"
              >
                Talk to us
              </a>
              .
            </p>
          ) : null}
        </div>
        <ul className="rounded-[20px] bg-card px-4 py-1 shadow-card sm:px-6">
          {FAQ.map((f) => (
            <FaqItem key={f.q} q={f.q} a={f.a} />
          ))}
        </ul>
      </section>
    </motion.div>
  );
}
