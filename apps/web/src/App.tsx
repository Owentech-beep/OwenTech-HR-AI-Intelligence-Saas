import { lazy, Suspense, type ReactNode } from "react";
import { Route, Routes } from "react-router";
import { useAuth } from "./auth/AuthContext";
import { RequireAuth } from "./components/RequireAuth";
import { AppShell } from "./components/ui/AppShell";
import { AuthLayout } from "./components/ui/AuthLayout";
import { PublicLayout } from "./components/ui/PublicLayout";
import { AcceptInvitationPage } from "./pages/AcceptInvitationPage";
import { AuthConfirmPage } from "./pages/AuthConfirmPage";
import { HomePage } from "./pages/HomePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { SignInPage } from "./pages/SignInPage";

// Pages load on first visit, so the sign-in screen doesn't download the dashboard (and vice versa).
const UsagePage = lazy(() => import("./pages/UsagePage").then((m) => ({ default: m.UsagePage })));
const PlatformPage = lazy(() => import("./pages/PlatformPage").then((m) => ({ default: m.PlatformPage })));
const AssistantPage = lazy(() => import("./pages/AssistantPage").then((m) => ({ default: m.AssistantPage })));
const DocumentsPage = lazy(() => import("./pages/DocumentsPage").then((m) => ({ default: m.DocumentsPage })));
const HelpPage = lazy(() => import("./pages/HelpPage").then((m) => ({ default: m.HelpPage })));
const LandingPage = lazy(() => import("./pages/LandingPage").then((m) => ({ default: m.LandingPage })));
const MePage = lazy(() => import("./pages/MePage").then((m) => ({ default: m.MePage })));
const RequestsPage = lazy(() => import("./pages/RequestsPage").then((m) => ({ default: m.RequestsPage })));
const NewRequestPage = lazy(() =>
  import("./pages/NewRequestPage").then((m) => ({ default: m.NewRequestPage })),
);
const RequestDetailPage = lazy(() =>
  import("./pages/RequestDetailPage").then((m) => ({ default: m.RequestDetailPage })),
);
const PricingPage = lazy(() => import("./pages/PricingPage").then((m) => ({ default: m.PricingPage })));

function Page({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <p role="status" className="py-24 text-center text-muted-foreground">
          Loading…
        </p>
      }
    >
      {children}
    </Suspense>
  );
}

/** "/": the marketing page for visitors, the dashboard for signed-in people. */
function RootRoute() {
  const { status } = useAuth();
  if (status === "signedIn") {
    return (
      <AppShell>
        <HomePage />
      </AppShell>
    );
  }
  if (status === "loading") {
    return (
      <p role="status" className="py-24 text-center text-muted-foreground">
        Checking your session…
      </p>
    );
  }
  return (
    <PublicLayout>
      <Page>
        <LandingPage />
      </Page>
    </PublicLayout>
  );
}

/** Routes. Expects to be rendered inside <AuthProvider>, <ThemeProvider> and a router. */
export function App() {
  return (
    <Routes>
      <Route index element={<RootRoute />} />
      <Route element={<PublicLayout />}>
        <Route
          path="pricing"
          element={
            <Page>
              <PricingPage />
            </Page>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      <Route element={<AuthLayout />}>
        <Route path="sign-in" element={<SignInPage />} />
        {/* Emailed links land here first; it signs the visitor in, then continues to a same-site path. */}
        <Route path="auth/confirm" element={<AuthConfirmPage />} />
        {/* Handles signed-out visitors itself (sign-in form), so it is outside RequireAuth. */}
        <Route path="accept-invitation" element={<AcceptInvitationPage />} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route
            path="me"
            element={
              <Page>
                <MePage />
              </Page>
            }
          />
          <Route
            path="documents"
            element={
              <Page>
                <DocumentsPage />
              </Page>
            }
          />
          {/* One route (optional id) so the page stays mounted when a new conversation gets its URL. */}
          <Route
            path="assistant/:conversationId?"
            element={
              <Page>
                <AssistantPage />
              </Page>
            }
          />
          <Route
            path="requests"
            element={
              <Page>
                <RequestsPage />
              </Page>
            }
          />
          <Route
            path="requests/new"
            element={
              <Page>
                <NewRequestPage />
              </Page>
            }
          />
          <Route
            path="requests/:requestId"
            element={
              <Page>
                <RequestDetailPage />
              </Page>
            }
          />
          <Route
            path="usage"
            element={
              <Page>
                <UsagePage />
              </Page>
            }
          />
          <Route
            path="platform"
            element={
              <Page>
                <PlatformPage />
              </Page>
            }
          />
          <Route
            path="help"
            element={
              <Page>
                <HelpPage />
              </Page>
            }
          />
        </Route>
      </Route>
    </Routes>
  );
}
