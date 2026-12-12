import { fireEvent, screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { vi } from "vitest";
import type { VerifyLinkResult } from "../auth/AuthContext";
import { AuthConfirmPage } from "./AuthConfirmPage";
import { fakeAuth, renderWithAuth } from "../test/renderWithAuth";

const NEXT = encodeURIComponent("/accept-invitation?invitationId=abc");

function renderConfirm(path: string, auth = fakeAuth()) {
  return renderWithAuth(
    <Routes>
      <Route path="/auth/confirm" element={<AuthConfirmPage />} />
      <Route path="/accept-invitation" element={<p>Invitation page</p>} />
      <Route path="/sign-in" element={<p>Sign-in page</p>} />
      <Route path="/" element={<p>Home page</p>} />
    </Routes>,
    { auth, path },
  );
}

// Each test uses its own token: verification is de-duplicated per token for the page's lifetime.
let n = 0;
const token = () => `hash-${++n}`;

describe("AuthConfirmPage", () => {
  it("verifies the emailed token once, then continues to the next page", async () => {
    const auth = fakeAuth();
    const hash = token();
    renderConfirm(`/auth/confirm?next=${NEXT}&token_hash=${hash}&type=invite`, auth);
    expect(await screen.findByText("Invitation page")).toBeInTheDocument();
    expect(auth.verifyEmailLink).toHaveBeenCalledTimes(1);
    expect(auth.verifyEmailLink).toHaveBeenCalledWith(hash, "invite");
  });

  it("shows progress while verifying", () => {
    const auth = fakeAuth({ verifyEmailLink: vi.fn(() => new Promise<VerifyLinkResult>(() => {})) });
    renderConfirm(`/auth/confirm?next=${NEXT}&token_hash=${token()}&type=email`, auth);
    expect(screen.getByRole("status")).toHaveTextContent("Confirming your link…");
  });

  it("never follows an off-site next address", async () => {
    renderConfirm(
      `/auth/confirm?next=${encodeURIComponent("//evil.example")}&token_hash=${token()}&type=email`,
    );
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });

  it("explains an expired or used link and offers the invitation page to get a new one", async () => {
    const auth = fakeAuth({
      status: "signedOut",
      user: null,
      verifyEmailLink: vi.fn().mockResolvedValue("invalid"),
    });
    renderConfirm(`/auth/confirm?next=${NEXT}&token_hash=${token()}&type=invite`, auth);
    expect(
      await screen.findByRole("heading", { name: "This link has expired or was already used" }),
    ).toHaveFocus();
    fireEvent.click(screen.getByRole("link", { name: "Get a new sign-in link" }));
    expect(screen.getByText("Invitation page")).toBeInTheDocument();
  });

  it("sends people to sign-in for an expired ordinary sign-in link", async () => {
    const auth = fakeAuth({
      status: "signedOut",
      user: null,
      verifyEmailLink: vi.fn().mockResolvedValue("invalid"),
    });
    renderConfirm(`/auth/confirm?next=%2Fme&token_hash=${token()}&type=email`, auth);
    fireEvent.click(await screen.findByRole("link", { name: "Get a new sign-in link" }));
    expect(screen.getByText("Sign-in page")).toBeInTheDocument();
  });

  it("offers a retry after a connection problem", async () => {
    const verifyEmailLink = vi.fn().mockResolvedValueOnce("failed").mockResolvedValueOnce("ok");
    const auth = fakeAuth({ verifyEmailLink });
    renderConfirm(`/auth/confirm?next=${NEXT}&token_hash=${token()}&type=invite`, auth);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Invitation page")).toBeInTheDocument();
    expect(verifyEmailLink).toHaveBeenCalledTimes(2);
  });

  it("rejects unsupported link types without calling Supabase", async () => {
    const auth = fakeAuth({ status: "signedOut", user: null });
    renderConfirm(`/auth/confirm?next=${NEXT}&token_hash=${token()}&type=recovery`, auth);
    expect(
      await screen.findByRole("heading", { name: "This link has expired or was already used" }),
    ).toBeInTheDocument();
    expect(auth.verifyEmailLink).not.toHaveBeenCalled();
  });

  it("reports Supabase's own error for an expired link", () => {
    renderConfirm(
      `/auth/confirm?next=${NEXT}&error_code=otp_expired`,
      fakeAuth({ status: "signedOut", user: null }),
    );
    expect(
      screen.getByRole("heading", { name: "This link has expired or was already used" }),
    ).toBeInTheDocument();
  });

  it("continues straight away for a visitor who is already signed in (older ?code= links)", () => {
    renderConfirm(`/auth/confirm?next=${NEXT}`);
    expect(screen.getByText("Invitation page")).toBeInTheDocument();
  });

  it("treats a missing token for a signed-out visitor as an invalid link", () => {
    renderConfirm(`/auth/confirm?next=${NEXT}`, fakeAuth({ status: "signedOut", user: null }));
    expect(
      screen.getByRole("heading", { name: "This link has expired or was already used" }),
    ).toBeInTheDocument();
  });
});
