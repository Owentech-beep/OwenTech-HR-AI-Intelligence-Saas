import { Navigate, useLocation } from "react-router";
import { useAuth } from "../auth/AuthContext";
import { MagicLinkForm } from "../components/MagicLinkForm";
import { safeNextPath } from "../lib/safeRedirect";

/** Where to continue after sign-in: the page that sent the visitor here, if it is a same-site path. */
function redirectTarget(state: unknown): string {
  const from = safeNextPath((state as { from?: unknown } | null)?.from);
  return from.startsWith("/sign-in") ? "/" : from;
}

export function SignInPage() {
  const { status } = useAuth();
  const location = useLocation();
  const next = redirectTarget(location.state);

  if (status === "signedIn") return <Navigate to={next} replace />;

  return (
    <div className="mx-auto w-full max-w-sm py-6 sm:py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        <MagicLinkForm
          title="Sign in"
          description="Enter your work email and we’ll send you a secure sign-in link. No password needed."
          nextPath={next}
        />
      </div>
      <p className="mt-4 text-center text-sm text-pretty text-slate-600">
        Access is by invitation from your company. Not invited yet? Ask your HR team.
      </p>
    </div>
  );
}
