import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { vi } from "vitest";
import type { MagicLinkResult } from "../auth/AuthContext";
import { SignInPage } from "./SignInPage";
import { fakeAuth, renderWithAuth } from "../test/renderWithAuth";

function renderSignIn(auth = fakeAuth({ status: "signedOut", user: null })) {
  return renderWithAuth(
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/" element={<p>Home page</p>} />
    </Routes>,
    { auth, path: "/sign-in" },
  );
}

function submit(email: string) {
  fireEvent.change(screen.getByLabelText("Work email"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
}

describe("SignInPage", () => {
  it("has a labelled email field and submit button", () => {
    renderSignIn();
    const input = screen.getByLabelText("Work email");
    expect(input).toHaveAttribute("type", "email");
    expect(input).toHaveAttribute("autocomplete", "email");
    expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeEnabled();
  });

  it("shows sending, then 'check your email' and moves focus to it", async () => {
    let resolve!: (r: MagicLinkResult) => void;
    const sendMagicLink = vi.fn(() => new Promise<MagicLinkResult>((r) => (resolve = r)));
    renderSignIn(fakeAuth({ status: "signedOut", user: null, sendMagicLink }));

    submit("  thandi@example.test ");

    expect(sendMagicLink).toHaveBeenCalledWith("thandi@example.test", "/");
    expect(screen.getByRole("button", { name: "Sending link…" })).toBeDisabled();

    await act(async () => resolve("sent"));

    const heading = await screen.findByRole("heading", { name: "Check your email" });
    await waitFor(() => expect(heading).toHaveFocus()); // focus moves in an effect after render
    expect(screen.getByText(/belongs to an OwenTech HR Intelligence account/)).toBeInTheDocument();
  });

  it("lets the user go back and use a different email", async () => {
    renderSignIn();
    submit("thandi@example.test");
    fireEvent.click(await screen.findByRole("button", { name: "Use a different email" }));
    expect(screen.getByLabelText("Work email")).toBeInTheDocument();
  });

  it("shows a generic error and keeps focus on the field", async () => {
    renderSignIn(
      fakeAuth({ status: "signedOut", user: null, sendMagicLink: vi.fn().mockResolvedValue("failed") }),
    );
    submit("thandi@example.test");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn’t send a sign-in link right now");
    // Never reveals whether the account exists.
    expect(alert).not.toHaveTextContent(/not found|no account|exist/i);
    const input = screen.getByLabelText("Work email");
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/couldn’t send/);
  });

  it("explains when sign-in is not configured", () => {
    renderSignIn(fakeAuth({ status: "unconfigured", user: null }));
    expect(screen.getByText("Sign-in isn’t available yet")).toBeInTheDocument();
    expect(screen.queryByLabelText("Work email")).not.toBeInTheDocument();
  });

  it("redirects signed-in users away from the sign-in page", () => {
    renderSignIn(fakeAuth());
    expect(screen.getByText("Home page")).toBeInTheDocument();
  });
});
