import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";

type FormState = "idle" | "sending" | "sent" | "error";

function redirectTarget(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" && from.startsWith("/") && from !== "/sign-in" ? from : "/";
}

export function SignInPage() {
  const { status, sendMagicLink } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [form, setForm] = useState<FormState>("idle");
  const inputRef = useRef<HTMLInputElement>(null);
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  const emailId = useId();
  const errorId = `${emailId}-error`;

  // Move focus with the state change so keyboard and screen-reader users land on the new content.
  useEffect(() => {
    if (form === "sent") sentHeadingRef.current?.focus();
    if (form === "error") inputRef.current?.focus();
  }, [form]);

  if (status === "signedIn") return <Navigate to={redirectTarget(location.state)} replace />;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (form === "sending") return;
    setForm("sending");
    const result = await sendMagicLink(email.trim());
    setForm(result === "sent" ? "sent" : "error");
  }

  return (
    <div className="mx-auto w-full max-w-sm py-6 sm:py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        {form === "sent" ? (
          <div className="space-y-3">
            <h1
              ref={sentHeadingRef}
              tabIndex={-1}
              className="text-xl font-semibold focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
            >
              Check your email
            </h1>
            <p className="text-pretty text-slate-600">
              If <span className="font-medium break-all text-slate-900">{email.trim()}</span> belongs to an
              OwenTech HR Intelligence account, we’ve sent a sign-in link to it. Open the link in this browser
              to continue.
            </p>
            <button
              type="button"
              onClick={() => {
                setForm("idle");
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              className="min-h-11 font-medium text-brand-600 underline-offset-4 hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
            >
              Use a different email
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold">Sign in</h1>
              <p className="text-pretty text-slate-600">
                Enter your work email and we’ll send you a secure sign-in link. No password needed.
              </p>
            </div>

            {status === "unconfigured" ? (
              <Notice tone="warning" title="Sign-in isn’t available yet">
                This build has no sign-in settings. Ask your administrator to configure it.
              </Notice>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor={emailId} className="block text-sm font-medium text-slate-900">
                    Work email
                  </label>
                  <input
                    ref={inputRef}
                    id={emailId}
                    type="email"
                    name="email"
                    autoComplete="email"
                    inputMode="email"
                    spellCheck={false}
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    aria-invalid={form === "error" || undefined}
                    aria-describedby={form === "error" ? errorId : undefined}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-400 focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600/30 focus-visible:outline-none sm:text-sm"
                    placeholder="name@company.co.za"
                  />
                  {form === "error" ? (
                    <p id={errorId} role="alert" className="text-sm text-red-700">
                      We couldn’t send a sign-in link right now. Check your connection and try again in a
                      minute.
                    </p>
                  ) : null}
                </div>
                <button
                  type="submit"
                  disabled={form === "sending"}
                  className="min-h-11 w-full rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white transition-colors hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"
                >
                  {form === "sending" ? "Sending link…" : "Email me a sign-in link"}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
      <p className="mt-4 text-center text-sm text-pretty text-slate-600">
        Access is by invitation from your company. Not invited yet? Ask your HR team.
      </p>
    </div>
  );
}
