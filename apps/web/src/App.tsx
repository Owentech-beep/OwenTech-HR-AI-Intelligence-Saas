import { Route, Routes } from "react-router";
import { AppLayout } from "./components/AppLayout";
import { AcceptInvitationPage } from "./pages/AcceptInvitationPage";
import { AuthConfirmPage } from "./pages/AuthConfirmPage";
import { DocumentsPage } from "./pages/DocumentsPage";
import { RequireAuth } from "./components/RequireAuth";
import { HomePage } from "./pages/HomePage";
import { MePage } from "./pages/MePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { SignInPage } from "./pages/SignInPage";

/** Routes. Expects to be rendered inside <AuthProvider> and a router. */
export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="sign-in" element={<SignInPage />} />
        {/* Emailed links land here first; it signs the visitor in, then continues to a same-site path. */}
        <Route path="auth/confirm" element={<AuthConfirmPage />} />
        {/* Handles signed-out visitors itself (sign-in form), so it is outside RequireAuth. */}
        <Route path="accept-invitation" element={<AcceptInvitationPage />} />
        <Route element={<RequireAuth />}>
          <Route index element={<HomePage />} />
          <Route path="me" element={<MePage />} />
          <Route path="documents" element={<DocumentsPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
