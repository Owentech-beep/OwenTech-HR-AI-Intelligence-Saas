import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { App } from "./App";
import { fakeAuth, renderWithAuth } from "./test/renderWithAuth";

const signedOut = () => fakeAuth({ status: "signedOut", user: null });

describe("App", () => {
  it("shows the product name and reports the API online", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), { status: 200 })),
    );
    renderWithAuth(<App />);
    expect(screen.getByRole("link", { name: /OwenTech HR Intelligence/ })).toBeInTheDocument();
    expect(await screen.findByText("API online")).toBeInTheDocument();
  });

  it("reports the API unreachable when the health check fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderWithAuth(<App />);
    expect(await screen.findByText("API unreachable")).toBeInTheDocument();
  });

  it("rejects a health response that does not match the shared contract", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "weird" }), { status: 200 })),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderWithAuth(<App />);
    expect(await screen.findByText("API unreachable")).toBeInTheDocument();
  });

  it("renders a not-found page for unknown routes", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    renderWithAuth(<App />, { path: "/does-not-exist" });
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });

  it("sends signed-out visitors to sign-in", () => {
    renderWithAuth(<App />, { auth: signedOut(), path: "/me" });
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
  });

  it("shows the invitation page to signed-out visitors instead of redirecting them", () => {
    renderWithAuth(<App />, {
      auth: signedOut(),
      path: "/accept-invitation?invitationId=6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11",
    });
    expect(screen.getByRole("heading", { name: "You’ve been invited" })).toBeInTheDocument();
  });

  it("routes emailed links to the confirm handler", () => {
    renderWithAuth(<App />, {
      auth: fakeAuth({ status: "loading", user: null }),
      path: "/auth/confirm?next=%2F",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Confirming your link…");
  });

  it("shows a session check while auth is loading", () => {
    renderWithAuth(<App />, { auth: fakeAuth({ status: "loading", user: null }), path: "/me" });
    expect(screen.getByRole("status")).toHaveTextContent("Checking your session…");
  });

  it("offers account navigation and sign out when signed in", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const { auth } = renderWithAuth(<App />);
    expect(screen.getByRole("link", { name: "My account" })).toHaveAttribute("href", "/me");
    expect(screen.getByRole("link", { name: "Documents" })).toHaveAttribute("href", "/documents");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(auth.signOut).toHaveBeenCalled();
  });
});
