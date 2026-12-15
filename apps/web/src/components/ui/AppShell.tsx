import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useOutlet } from "react-router";
import { AnimatePresence, MotionConfig, motion, useAnimate, useReducedMotion } from "motion/react";
import { ChevronDown, Ellipsis, LogOut, MessagesSquare, Moon, Sun, UserRound, X } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { ROLE_LABEL } from "../../lib/roles";
import { useTheme } from "../../theme/theme";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { WorkspaceProvider } from "../../workspace/WorkspaceProvider";
import { ApiStatusPill } from "./ApiStatusPill";
import { Avatar } from "./Avatar";
import { Logo, PRODUCT_NAME } from "./Logo";
import { EASE_IN_OUT, EASE_OUT, pageVariants } from "./motion";
import { activeItem, visibleGroups, type NavGroup, type NavItem } from "./navigation";

/* ----------------------------------------------------------------- sidebar */

function Sidebar({ groups, current }: { groups: NavGroup[]; current?: NavItem }) {
  const reduce = useReducedMotion();
  const [rail, run] = useAnimate<HTMLSpanElement>();
  const refs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const lastY = useRef<number | null>(null);

  // The green rail slides to the current page, like the template's sidebar.
  useLayoutEffect(() => {
    const el = current ? refs.current[current.to] : null;
    const r = rail.current;
    if (!r) return;
    if (!el) {
      void run(r, { opacity: 0 }, { duration: 0 });
      lastY.current = null;
      return;
    }
    const y = el.offsetTop + (el.offsetHeight - 40) / 2;
    if (lastY.current === null || reduce) void run(r, { y, opacity: 1 }, { duration: 0 });
    else void run(r, { y, opacity: 1 }, { duration: 0.5, ease: EASE_IN_OUT });
    lastY.current = y;
  }, [current, reduce, run, rail, groups]);

  return (
    <motion.aside
      aria-label="Sidebar"
      initial={{ opacity: 0, x: -24 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.7, ease: EASE_OUT }}
      className="fy-scroll hidden h-full w-[232px] flex-none flex-col overflow-y-auto overscroll-contain rounded-[26px] bg-muted pt-[22px] pb-[18px] lg:flex xl:w-[252px]"
    >
      <Link to="/" className="fy-focus mx-4 flex items-center gap-3 rounded-2xl px-2.5 py-1">
        <Logo className="size-10 text-brand-mark" />
        <span className="truncate text-[20px] font-semibold tracking-[-0.03em]">{PRODUCT_NAME}</span>
      </Link>
      <div className="relative mt-8">
        <span
          ref={rail}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 z-[1] h-10 w-[5px] rounded-r-md bg-brand-700 opacity-0"
        />
        {groups.map((g, gi) => (
          <nav key={g.id} aria-labelledby={`nav-${g.id}`} className={gi ? "mt-5" : ""}>
            <p
              id={`nav-${g.id}`}
              className="px-7 pb-3 text-xs font-medium tracking-[0.06em] text-faint uppercase"
            >
              {g.label}
            </p>
            <ul>
              {g.items.map((n) => {
                const on = n === current;
                const Icon = n.icon;
                return (
                  <li key={n.to}>
                    <NavLink
                      ref={(el) => {
                        refs.current[n.to] = el;
                      }}
                      to={n.to}
                      end={n.to === "/"}
                      className={`fy-focus-in relative flex w-full items-center gap-3.5 px-7 py-2.5 text-left text-[15.5px] transition-colors duration-200 ${
                        on ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Icon
                        aria-hidden="true"
                        className={`size-[22px] flex-none transition-colors ${on ? "text-brand-mark" : ""}`}
                        strokeWidth={1.7}
                      />
                      {n.label}
                      {n.soon ? (
                        <span className="ml-auto rounded-md bg-brand-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-text">
                          Soon
                        </span>
                      ) : null}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </nav>
        ))}
      </div>
      <div className="fy-swirl mx-[18px] mt-auto rounded-[20px] px-4 pt-[18px] pb-4">
        <span className="grid size-[26px] place-items-center rounded-full bg-on-deep text-on-deep-ink">
          <MessagesSquare aria-hidden="true" className="size-[14px]" strokeWidth={2} />
        </span>
        <p className="mt-3 max-w-[10em] text-[18px] leading-[1.15] tracking-[-0.02em]">
          Questions about leave or policy?
        </p>
        <p className="mt-1.5 text-xs text-on-deep-muted">Answers from your company’s own documents.</p>
        <Link
          to="/assistant"
          className="mt-4 block w-full rounded-full bg-brand-800 p-2.5 text-center text-[13.5px] font-semibold text-inherit transition-colors hover:bg-brand-700 focus-visible:shadow-[0_0_0_2px_var(--on-deep)] focus-visible:outline-none"
        >
          Ask the HR assistant
        </Link>
      </div>
    </motion.aside>
  );
}

/* ------------------------------------------------------------ account menu */

function AccountMenu() {
  const { user, signOut } = useAuth();
  const { state } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const name = state.kind === "ready" ? (state.me.user.fullName ?? state.me.user.email) : (user?.email ?? "");
  const email = state.kind === "ready" ? state.me.user.email : (user?.email ?? "");

  useEffect(() => {
    if (!open) return;
    boxRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const away = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node))
        setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        className="fy-focus flex items-center gap-3 rounded-full py-0.5 pr-2 pl-0.5 text-left"
      >
        <Avatar name={name || "?"} size={44} />
        {/* The button's name is its visible text (WCAG 2.5.3), with the purpose for screen readers in front.
            Below xl the name and email aren't shown, but screen readers still hear them. */}
        <span className="sr-only">Account menu for </span>
        <span className="min-w-0 max-xl:sr-only xl:grid">
          <span className="max-w-[180px] truncate text-[15px] leading-tight font-medium">
            {name || "you"}
          </span>
          {email ? <span className="sr-only">, </span> : null}
          <span className="max-w-[180px] truncate text-[13px] text-muted-foreground">{email}</span>
        </span>
        <ChevronDown aria-hidden="true" className="hidden size-4 text-muted-foreground sm:block" />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div
            ref={boxRef}
            id={menuId}
            initial={{ opacity: 0, scale: 0.92, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -4, transition: { duration: 0.15 } }}
            transition={{ type: "spring", bounce: 0, duration: 0.45 }}
            className="absolute top-[calc(100%+10px)] right-0 z-50 w-[260px] origin-top-right rounded-[18px] bg-card p-2 shadow-pop"
          >
            <p className="truncate px-3 pt-2 text-sm font-semibold">{name}</p>
            <p className="truncate px-3 pb-2 text-xs text-muted-foreground">{email}</p>
            <Link
              to="/me"
              onClick={() => setOpen(false)}
              className="fy-focus-in flex h-11 items-center gap-3 rounded-[12px] px-3 text-[14.5px] hover:bg-muted"
            >
              <UserRound aria-hidden="true" className="size-[18px] text-muted-foreground" />
              My account
            </Link>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOut().finally(() => setSigningOut(false));
              }}
              className="fy-focus-in flex h-11 w-full items-center gap-3 rounded-[12px] px-3 text-left text-[14.5px] text-danger hover:bg-danger-soft disabled:opacity-60"
            >
              <LogOut aria-hidden="true" className="size-[18px]" />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* ----------------------------------------------------------------- top bar */

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const dark = theme === "dark";
  return (
    <motion.button
      type="button"
      whileHover={{ y: -2 }}
      onClick={() => setTheme(dark ? "light" : "dark")}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="fy-focus relative grid size-11 flex-none place-items-center overflow-hidden rounded-full bg-card sm:size-12"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={theme}
          initial={{ y: 8, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -8, opacity: 0 }}
          transition={{ duration: 0.3, ease: EASE_OUT }}
        >
          {dark ? (
            <Sun aria-hidden="true" className="size-5" strokeWidth={1.8} />
          ) : (
            <Moon aria-hidden="true" className="size-5" strokeWidth={1.8} />
          )}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

function CompanyPill() {
  const { state } = useWorkspace();
  if (state.kind !== "ready") return null;
  const active = state.active;
  return (
    <Link
      to="/me"
      className="fy-focus flex min-w-0 items-center gap-2.5 rounded-full bg-card py-1.5 pr-4 pl-1.5 sm:h-12"
    >
      {/* Named by its visible text (WCAG 2.5.3): company, role, then where it goes. */}
      <span
        aria-hidden="true"
        className="grid size-8 flex-none place-items-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand-text sm:size-9"
      >
        {active ? active.company.name.slice(0, 1).toUpperCase() : "?"}
      </span>
      <span className="grid min-w-0">
        <span className="truncate text-[14px] leading-tight font-semibold">
          {active ? active.company.name : "Choose a company"}
        </span>
        <span className="sr-only">, </span>
        <span className="truncate text-[12px] text-muted-foreground max-sm:sr-only sm:block">
          {active ? ROLE_LABEL[active.role] : "You belong to more than one"}
        </span>
        <span className="sr-only">. Open your account</span>
      </span>
    </Link>
  );
}

function TopBar() {
  return (
    <motion.header
      initial={{ opacity: 0, y: -14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.08 }}
      className="relative z-30 flex items-center gap-2 rounded-[22px] bg-muted p-2.5 sm:gap-3 sm:rounded-[26px] sm:px-4 sm:py-3"
    >
      <Link to="/" className="fy-focus grid size-11 flex-none place-items-center rounded-full lg:hidden">
        <Logo className="size-9 text-brand-mark" />
        <span className="sr-only">{PRODUCT_NAME} home</span>
      </Link>
      <div className="min-w-0 flex-1 sm:flex-none">
        <CompanyPill />
      </div>
      <div className="ml-auto flex items-center gap-1.5 sm:gap-3">
        {import.meta.env.DEV ? <ApiStatusPill /> : null}
        <ThemeToggle />
        <AccountMenu />
      </div>
    </motion.header>
  );
}

/* ------------------------------------------------------------ phone tab bar */

const PHONE_MAIN = ["/", "/assistant", "/documents"];

function TabBar({ groups, current }: { groups: NavGroup[]; current?: NavItem }) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const sheetId = useId();
  const all = groups.flatMap((g) => g.items);
  const main = all.filter((n) => PHONE_MAIN.includes(n.to));
  const more = groups
    .map((g) => ({ ...g, items: g.items.filter((n) => !PHONE_MAIN.includes(n.to)) }))
    .filter((g) => g.items.length > 0);
  const moreOn = !!current && !PHONE_MAIN.includes(current.to);

  useEffect(() => {
    if (!open) return;
    sheetRef.current?.querySelector<HTMLElement>("a")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        moreRef.current?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open]);

  const cell = (on: boolean) =>
    `fy-focus-in relative flex h-14 w-full flex-col items-center justify-center gap-1 rounded-full text-[11.5px] leading-none font-semibold transition-colors sm:text-[12.5px] ${
      on ? "text-on-deep" : "text-muted-foreground hover:text-foreground"
    }`;
  const pill = (
    <motion.span
      layoutId="tab-pill"
      className="fy-primary absolute inset-0 rounded-full"
      transition={{ type: "spring", bounce: 0, duration: 0.45 }}
    />
  );

  return (
    <div className="lg:hidden">
      <AnimatePresence>
        {open ? (
          <motion.button
            key="scrim"
            type="button"
            tabIndex={-1}
            aria-label="Close more pages"
            onClick={() => setOpen(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[39] cursor-default bg-[rgb(13_24_17/0.32)] backdrop-blur-[2px]"
          />
        ) : null}
        {open ? (
          <motion.div
            key="sheet"
            ref={sheetRef}
            id={sheetId}
            role="dialog"
            aria-modal="true"
            aria-label="More pages"
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.98, transition: { duration: 0.16 } }}
            transition={{ type: "spring", bounce: 0, duration: 0.45 }}
            className="fixed inset-x-4 bottom-[calc(92px+env(safe-area-inset-bottom))] z-[41] mx-auto max-w-[360px] origin-bottom-right rounded-[22px] bg-card p-2.5 shadow-pop"
          >
            <div className="flex items-center justify-between px-2.5 pt-1 pb-1">
              <p className="text-[15px] font-semibold">More</p>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  moreRef.current?.focus();
                }}
                aria-label="Close"
                className="fy-focus grid size-9 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X aria-hidden="true" className="size-[18px]" />
              </button>
            </div>
            {more.map((g) => (
              <nav key={g.id} aria-label={g.label} className="mt-1">
                <ul className="grid gap-0.5">
                  {g.items.map((n) => {
                    const on = n === current;
                    const Icon = n.icon;
                    return (
                      <li key={n.to}>
                        <NavLink
                          to={n.to}
                          onClick={() => setOpen(false)}
                          className={`fy-focus-in flex h-12 w-full items-center gap-3 rounded-[14px] px-3 text-[15px] transition-colors ${
                            on
                              ? "bg-brand-soft font-semibold text-foreground"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground"
                          }`}
                        >
                          <Icon aria-hidden="true" className="size-5 flex-none" strokeWidth={1.8} />
                          {n.label}
                          {n.soon ? <span className="ml-auto text-xs text-brand-text">Soon</span> : null}
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-3 z-40 flex justify-center px-4 pb-[env(safe-area-inset-bottom)]"
      >
        <ul
          className="grid w-full max-w-[380px] gap-1 rounded-full bg-card p-1.5 shadow-pop"
          style={{ gridTemplateColumns: `repeat(${main.length + 1}, minmax(0, 1fr))` }}
        >
          {main.map((n) => {
            const on = n === current;
            const Icon = n.icon;
            return (
              <li key={n.to}>
                <NavLink to={n.to} end={n.to === "/"} className={cell(on)}>
                  {on ? pill : null}
                  <Icon aria-hidden="true" className="relative size-5" strokeWidth={1.8} />
                  <span className="relative">{n.label === "HR assistant" ? "Assistant" : n.label}</span>
                </NavLink>
              </li>
            );
          })}
          <li>
            <button
              ref={moreRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls={open ? sheetId : undefined}
              onClick={() => setOpen((o) => !o)}
              className={cell(moreOn)}
            >
              {moreOn ? pill : null}
              <Ellipsis aria-hidden="true" className="relative size-5" strokeWidth={1.8} />
              <span className="relative">More</span>
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}

/* -------------------------------------------------------------------- shell */

/**
 * What counts as a "new page" for the page transition. Moving inside the assistant (/assistant →
 * /assistant/<id> when the first question creates the conversation) must NOT remount it: that would throw away
 * the answer still on its way (found by the M9 E2E journeys).
 */
export function pageTransitionKey(pathname: string): string {
  return pathname === "/assistant" || pathname.startsWith("/assistant/") ? "/assistant" : pathname;
}

function ShellFrame({ children }: { children?: ReactNode }) {
  const location = useLocation();
  const outlet = useOutlet();
  const { state } = useWorkspace();
  const groups = visibleGroups(state);
  const current = activeItem(
    location.pathname,
    groups.flatMap((g) => g.items),
  );
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [location.pathname]);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[100rem] gap-[14px] p-2.5 sm:p-[14px] lg:h-dvh lg:min-h-0 lg:overflow-hidden">
      <Sidebar groups={groups} current={current} />
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:gap-[14px] lg:min-h-0">
        <TopBar />
        <main
          ref={mainRef}
          id="main"
          className="fy-scroll min-w-0 flex-1 rounded-[22px] bg-muted px-2.5 pt-6 pb-28 sm:rounded-[26px] sm:px-[22px] lg:min-h-0 lg:overflow-y-auto lg:pb-[22px]"
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={pageTransitionKey(location.pathname)}
              variants={pageVariants}
              initial="hidden"
              animate="show"
              exit="exit"
              className="lg:flex lg:min-h-full lg:flex-col"
            >
              {children ?? outlet}
            </motion.div>
          </AnimatePresence>
          <p className="mt-8 px-1 text-xs text-faint">
            HR information assistant — answers come from your company’s documents. Not legal advice; it never
            makes HR decisions.
          </p>
        </main>
      </div>
      <TabBar groups={groups} current={current} />
    </div>
  );
}

/** Signed-in layout: sidebar, top bar, animated page area and the phone tab bar. */
export function AppShell({ children }: { children?: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <WorkspaceProvider>
        <a
          href="#main"
          className="sr-only z-[80] rounded-full bg-card px-4 py-2 font-medium shadow-pop focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>
        <ShellFrame>{children}</ShellFrame>
      </WorkspaceProvider>
    </MotionConfig>
  );
}
