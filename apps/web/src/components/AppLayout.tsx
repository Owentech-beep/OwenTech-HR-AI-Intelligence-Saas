import { useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { useAuth } from "../auth/AuthContext";

// Corbel-style pill navigation: the current page is a dark pill inside a light track.
const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex min-h-9 items-center rounded-full px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none ${
    isActive ? "bg-brand-900 text-white" : "text-slate-700 hover:bg-white"
  }`;

/** App shell. Shows account navigation and sign-out when signed in. */
export function AppLayout() {
  const { status, user, signOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const signedIn = status === "signedIn";

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <Link
            to="/"
            className="flex items-center gap-2 font-semibold text-brand-900 focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
          >
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-lg bg-brand-600 text-sm text-white"
            >
              OT
            </span>
            <span>OwenTech HR Intelligence</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
              Development build
            </span>
            {signedIn ? (
              <nav aria-label="Account" className="flex flex-wrap items-center gap-1">
                <div className="flex items-center gap-1 rounded-full bg-slate-100 p-1">
                  {/* Shown to every member; the API decides access and the page explains a 403. */}
                  <NavLink to="/documents" className={navLinkClass}>
                    Documents
                  </NavLink>
                  <NavLink to="/me" className={navLinkClass}>
                    My account
                  </NavLink>
                </div>
                {user?.email ? (
                  <span className="hidden max-w-48 truncate px-2 text-sm text-slate-600 sm:inline">
                    {user.email}
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={() => {
                    setSigningOut(true);
                    void signOut().finally(() => setSigningOut(false));
                  }}
                  className="min-h-11 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none disabled:opacity-60"
                >
                  {signingOut ? "Signing out…" : "Sign out"}
                </button>
              </nav>
            ) : null}
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-500">
        © OwenTech · HR information assistant — not legal advice
      </footer>
    </div>
  );
}
