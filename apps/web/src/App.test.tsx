import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import type { PublicPlansResponse } from "@owentech/shared";
import { App } from "./App";
import { fakeAuth, jsonResponse, meResponse, membership, renderWithAuth } from "./test/renderWithAuth";

const signedOut = () => fakeAuth({ status: "signedOut", user: null });

const PLANS: PublicPlansResponse = {
  currency: "ZAR",
  plans: [
    {
      code: "essential",
      version: 1,
      name: "Essential",
      monthlyFeeZar: "2999.00",
      onboardingFeeZar: "7500.00",
      employeeSeatCap: 50,
      monthlyAiUnitAllowance: 1000,
      status: "draft",
    },
    {
      code: "professional",
      version: 1,
      name: "Professional",
      monthlyFeeZar: "6999.00",
      onboardingFeeZar: null,
      employeeSeatCap: 150,
      monthlyAiUnitAllowance: 3000,
      status: "draft",
    },
  ],
};

/** Fake API: answers by path, so each test only says what differs. */
function stubApi(routes: { health?: () => Promise<Response>; me?: () => Promise<Response> } = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/health/live")) {
      return routes.health?.() ?? Promise.resolve(jsonResponse({ status: "ok" }));
    }
    if (url.endsWith("/plans")) return Promise.resolve(jsonResponse(PLANS));
    if (url.endsWith("/me")) {
      return (
        routes.me?.() ?? Promise.resolve(jsonResponse(meResponse([membership("A", { role: "hr_manager" })])))
      );
    }
    if (url.includes("/knowledge/documents")) return Promise.resolve(jsonResponse({ documents: [] }));
    if (url.endsWith("/assistant/status")) return Promise.resolve(jsonResponse({ available: true }));
    if (url.includes("/conversations"))
      return Promise.resolve(jsonResponse({ conversations: [], nextCursor: null }));
    return Promise.resolve(jsonResponse({}, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("App", () => {
  describe("signed out", () => {
    it("shows the landing page with live pricing at /", async () => {
      stubApi();
      renderWithAuth(<App />, { auth: signedOut() });
      expect(
        await screen.findByRole("heading", { level: 1, name: "HR answers your people can trust" }),
      ).toBeInTheDocument();
      expect(screen.getAllByRole("link", { name: "Sign in" })[0]).toHaveAttribute("href", "/sign-in");
      expect(await screen.findByText("R2,999")).toBeInTheDocument();
      expect(screen.getByText("R6,999")).toBeInTheDocument();
      expect(screen.getByText(/Launch pricing/)).toBeInTheDocument();
    });

    it("explains when the price list can't load and lets the visitor retry", async () => {
      const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      renderWithAuth(<App />, { auth: signedOut(), path: "/pricing" });
      expect(
        await screen.findByRole("heading", { level: 1, name: "One monthly price per company" }),
      ).toBeInTheDocument();
      expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t load the price list");

      stubApi();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("R2,999")).toBeInTheDocument();
    });

    it("sends visitors to sign-in from a private page", () => {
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

    it("renders a not-found page for unknown routes", () => {
      stubApi();
      renderWithAuth(<App />, { auth: signedOut(), path: "/does-not-exist" });
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    });
  });

  describe("while auth loads", () => {
    it("routes emailed links to the confirm handler", () => {
      renderWithAuth(<App />, {
        auth: fakeAuth({ status: "loading", user: null }),
        path: "/auth/confirm?next=%2F",
      });
      expect(screen.getByRole("status")).toHaveTextContent("Confirming your link…");
    });

    it("shows a session check on private pages", () => {
      renderWithAuth(<App />, { auth: fakeAuth({ status: "loading", user: null }), path: "/me" });
      expect(screen.getByRole("status")).toHaveTextContent("Checking your session…");
    });

    it("shows a session check at / instead of flashing the landing page", () => {
      renderWithAuth(<App />, { auth: fakeAuth({ status: "loading", user: null }) });
      expect(screen.getByRole("status")).toHaveTextContent("Checking your session…");
      expect(
        screen.queryByRole("heading", { name: "HR answers your people can trust" }),
      ).not.toBeInTheDocument();
    });
  });

  describe("signed in", () => {
    it("shows the dashboard at / with the company, role and dev API status", async () => {
      stubApi();
      renderWithAuth(<App />);
      expect(await screen.findByRole("heading", { level: 1, name: /, Thandi$/ })).toBeInTheDocument();
      expect(screen.getByText("Acacia Logistics · HR manager")).toBeInTheDocument();
      expect(await screen.findByText(/API online/)).toBeInTheDocument();
      expect(await screen.findByText("Documents in use")).toBeInTheDocument();
    });

    it("reports the API unreachable when the health check fails", async () => {
      stubApi({ health: () => Promise.reject(new TypeError("Failed to fetch")) });
      vi.spyOn(console, "warn").mockImplementation(() => {});
      renderWithAuth(<App />);
      expect(await screen.findByText(/API unreachable/)).toBeInTheDocument();
    });

    it("rejects a health response that does not match the shared contract", async () => {
      stubApi({ health: () => Promise.resolve(jsonResponse({ status: "weird" })) });
      vi.spyOn(console, "warn").mockImplementation(() => {});
      renderWithAuth(<App />);
      expect(await screen.findByText(/API unreachable/)).toBeInTheDocument();
    });

    it("shows Documents only to roles that can read the knowledge base", async () => {
      stubApi({ me: () => Promise.resolve(jsonResponse(meResponse([membership("A")]))) });
      renderWithAuth(<App />);
      await screen.findByText("Acacia Logistics · Employee");
      expect(screen.queryByRole("link", { name: "Documents" })).not.toBeInTheDocument();
      expect(screen.queryByText("Documents in use")).not.toBeInTheDocument();
    });

    it("offers account navigation and sign out from the account menu", async () => {
      stubApi();
      const { auth } = renderWithAuth(<App />);
      const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
      expect(await within(sidebar).findByRole("link", { name: "Documents" })).toHaveAttribute(
        "href",
        "/documents",
      );
      expect(within(sidebar).getByRole("link", { name: "My account" })).toHaveAttribute("href", "/me");

      const menuButton = screen.getByRole("button", { name: /^Account menu for/ });
      expect(menuButton).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(menuButton);
      expect(menuButton).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      expect(auth.signOut).toHaveBeenCalled();
    });

    it("opens the HR assistant chat at /assistant", async () => {
      stubApi();
      renderWithAuth(<App />, { path: "/assistant" });
      expect(await screen.findByRole("heading", { level: 1, name: "HR assistant" })).toBeInTheDocument();
      expect(await screen.findByRole("textbox", { name: "Your question" })).toBeInTheDocument();
      expect(screen.queryByText("Coming soon")).not.toBeInTheDocument();
    });

    it("shows a coming-soon page for areas built in later milestones", async () => {
      stubApi();
      renderWithAuth(<App />, { path: "/requests" });
      expect(await screen.findByRole("heading", { level: 1, name: "HR requests" })).toBeInTheDocument();
      expect(screen.getByText("Coming soon")).toBeInTheDocument();
    });
  });
});
