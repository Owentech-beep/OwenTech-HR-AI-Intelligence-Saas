import { Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "../auth/AuthContext";

/**
 * Sends signed-out visitors to the sign-in page. This is navigation only — the API rejects
 * unauthenticated requests on its own, so hiding pages here is not a security boundary.
 */
export function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();

  if (status === "loading") {
    return (
      <p role="status" className="py-12 text-center text-muted-foreground">
        Checking your session…
      </p>
    );
  }
  if (status !== "signedIn") {
    return <Navigate to="/sign-in" replace state={{ from: location.pathname }} />;
  }
  return <Outlet />;
}
