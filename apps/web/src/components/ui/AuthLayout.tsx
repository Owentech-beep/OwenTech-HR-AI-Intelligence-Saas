import type { ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { MotionConfig, motion } from "motion/react";
import { FileCheck2, Lock, MessagesSquare } from "lucide-react";
import { ThemeToggle } from "./AppShell";
import { Logo, PRODUCT_NAME } from "./Logo";
import { EASE_OUT } from "./motion";

const POINTS = [
  { icon: MessagesSquare, text: "Answers from your company’s own HR documents" },
  { icon: FileCheck2, text: "Every policy answer shows its source" },
  { icon: Lock, text: "Your company’s workspace is private to it" },
];

/** Sign-in, email-link and invitation pages: the form card on the left, the brand panel on the right. */
export function AuthLayout({ children }: { children?: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto grid min-h-dvh w-full max-w-[90rem] gap-[14px] p-2.5 sm:p-[14px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col rounded-[26px] bg-muted p-4 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <Link to="/" className="fy-focus flex items-center gap-2.5 rounded-2xl pr-2">
              <Logo className="size-10 text-brand-mark" />
              <span className="text-[19px] font-semibold tracking-[-0.03em]">{PRODUCT_NAME}</span>
            </Link>
            <ThemeToggle />
          </div>
          <main id="main" className="flex flex-1 items-center justify-center py-10">
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.7, ease: EASE_OUT }}
              className="w-full max-w-[440px] rounded-[22px] bg-card p-6 text-foreground shadow-card sm:p-8"
            >
              {children ?? <Outlet />}
            </motion.div>
          </main>
          <p className="text-center text-xs text-faint">
            HR information assistant — not legal advice. ·{" "}
            <Link to="/pricing" className="fy-focus rounded underline-offset-4 hover:underline">
              Pricing
            </Link>
          </p>
        </div>
        <motion.aside
          aria-label={`About ${PRODUCT_NAME}`}
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.8, ease: EASE_OUT, delay: 0.1 }}
          className="fy-swirl hidden flex-col justify-end rounded-[26px] p-10 lg:flex xl:p-14"
        >
          <p className="max-w-md text-[38px] leading-[1.08] font-semibold tracking-[-0.035em] xl:text-[46px]">
            Reliable HR answers for every employee.
          </p>
          <ul className="mt-8 grid max-w-md gap-4">
            {POINTS.map((p) => (
              <li key={p.text} className="flex items-center gap-3 text-[15.5px] text-on-deep-muted">
                <span className="grid size-9 flex-none place-items-center rounded-full bg-white/12">
                  <p.icon aria-hidden="true" className="size-[18px]" strokeWidth={1.9} />
                </span>
                {p.text}
              </li>
            ))}
          </ul>
        </motion.aside>
      </div>
    </MotionConfig>
  );
}
