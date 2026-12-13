import type { ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { MotionConfig, motion } from "motion/react";
import { useAuth } from "../../auth/AuthContext";
import { primaryButton, secondaryButton } from "../buttons";
import { ThemeToggle } from "./AppShell";
import { Logo, PRODUCT_NAME } from "./Logo";
import { EASE_OUT } from "./motion";

const LINKS = [
  { href: "/#features", label: "Features" },
  { href: "/#how-it-works", label: "How it works" },
  { href: "/pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
];

/** Marketing pages (landing, pricing, not found): floating header bar, wide content, simple footer. */
export function PublicLayout({ children }: { children?: ReactNode }) {
  const { status } = useAuth();
  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex min-h-dvh w-full max-w-[90rem] flex-col gap-[14px] p-2.5 sm:p-[14px]">
        <motion.header
          initial={{ opacity: 0, y: -14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="sticky top-2.5 z-30 flex items-center gap-2 rounded-[22px] bg-muted/95 p-2.5 backdrop-blur sm:top-[14px] sm:gap-4 sm:rounded-[26px] sm:px-4 sm:py-3"
        >
          <Link to="/" className="fy-focus flex items-center gap-2.5 rounded-2xl pr-2">
            <Logo className="size-9 text-brand-mark sm:size-10" />
            <span className="hidden text-[19px] font-semibold tracking-[-0.03em] sm:inline">
              {PRODUCT_NAME}
            </span>
          </Link>
          <nav aria-label="Site" className="ml-2 hidden items-center gap-1 md:flex">
            {LINKS.map((l) => (
              <a
                key={l.href}
                href={l.href}
                className="fy-focus rounded-full px-3.5 py-2 text-[14.5px] font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
              >
                {l.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5 sm:gap-3">
            <a
              href="/pricing"
              className="fy-focus rounded-full px-3 py-2 text-[14.5px] font-medium text-muted-foreground hover:text-foreground md:hidden"
            >
              Pricing
            </a>
            <ThemeToggle />
            {status === "signedIn" ? (
              <Link to="/" className={primaryButton}>
                Open app
              </Link>
            ) : (
              <Link to="/sign-in" className={secondaryButton}>
                Sign in
              </Link>
            )}
          </div>
        </motion.header>

        <main id="main" className="flex-1">
          {children ?? <Outlet />}
        </main>

        <footer className="rounded-[22px] bg-muted px-5 py-6 text-sm text-muted-foreground sm:rounded-[26px] sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span className="flex items-center gap-2.5">
              <Logo className="size-7 text-brand-mark" />
              <span className="font-semibold text-foreground">{PRODUCT_NAME}</span>
              <span>· HR operations for South African teams</span>
            </span>
            <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
              <a className="fy-focus rounded hover:text-foreground" href="/pricing">
                Pricing
              </a>
              <a className="fy-focus rounded hover:text-foreground" href="/#faq">
                FAQ
              </a>
              <Link className="fy-focus rounded hover:text-foreground" to="/sign-in">
                Sign in
              </Link>
            </nav>
          </div>
          <p className="mt-4 text-xs text-faint">
            © OwenTech. The HR assistant gives information from your company’s own documents. It is not legal
            advice and it never makes HR decisions.
          </p>
        </footer>
      </div>
    </MotionConfig>
  );
}
