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
    <div>
      <MagicLinkForm
        title="Sign in"
        description="Enter your work email and we’ll send you a secure sign-in link. No password needed."
        nextPath={next}
      />
      <p className="mt-6 border-t border-border pt-5 text-center text-sm text-pretty text-muted-foreground">
        Access is by invitation from your company. Not invited yet? Ask your HR team.
      </p>
    </div>
  );
}
