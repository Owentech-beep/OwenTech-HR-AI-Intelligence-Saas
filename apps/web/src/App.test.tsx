import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import type {
  CompanyDashboardResponse,
  CompanyUsageResponse,
  PlatformUsageResponse,
  PublicPlansResponse,
} from "@owentech/shared";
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

const FEATURES = {
  assistant: true,
  knowledge: true,
  hr_requests: true,
  email_notifications: true,
  usage_dashboard: true,
};

const USAGE: CompanyUsageResponse = {
  periodStart: "2026-11-30T22:00:00.000Z",
  periodEnd: "2026-12-31T22:00:00.000Z",
  plan: { code: "essential", name: "Essential", version: 1, status: "draft", subscriptionStatus: "trial" },
  seats: { cap: 50, members: 12, pendingInvites: 3 },
  units: { allowance: 1000, blockUnits: 0, total: 1000, used: "850.1235", percent: 85, level: "warning" },
  features: FEATURES,
};

const DASHBOARD: CompanyDashboardResponse = {
  periodStart: "2026-11-30T22:00:00.000Z",
  activeUsers: 9,
  documentsByStatus: { active: 4, failed: 1 },
  requestsByStatus: { open: 2, in_progress: 1, resolved: 5 },
  requestsCreated: 8,
  medianFirstResponseHours: 3.5,
  answers: { answered: 40, abstained: 6 },
  abstentionReasons: [{ reason: "not_in_documents", count: 4 }],
  feedback: { helpful: 12, notHelpful: 2 },
  unitsByDay: [
    { day: "2026-12-01", units: "120.5" },
    { day: "2026-12-03", units: "60" },
  ],
  recentChanges: [{ action: "document.activated", targetType: "document", at: "2026-12-02T08:00:00.000Z" }],
};

const PLATFORM: PlatformUsageResponse = {
  periodStart: "2026-11-30T22:00:00.000Z",
  companies: [
    {
      companyId: "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
      name: "Acacia Logistics",
      slug: "acacia-logistics",
      companyStatus: "active",
      plan: {
        code: "essential",
        name: "Essential",
        version: 1,
        subscriptionStatus: "active",
        monthlyFeeZar: "2999.00",
      },
      seats: { cap: 50, members: 12, pendingInvites: 0 },
      units: { allowance: 1000, blockUnits: 0, total: 1000, used: "300", percent: 30, level: "ok" },
      costZar: "650.00",
      costPercentOfFee: 21.7,
      overGuardrail: true,
      hasOverrides: false,
    },
  ],
  totals: { companies: 1, seats: 12, units: "300", costZar: "650.00", monthlyFeesZar: "2999.00" },
};

const HEALTH = {
  jobs: {
    queued: 0,
    running: 0,
    failedLast24h: 0,
    deadLast24h: 0,
    oldestQueuedSeconds: null,
    lastFinishedAt: null,
  },
  alerts: {
    configured: false,
    pending: 0,
    retrying: 0,
    deadLetter: 1,
    oldestPendingSeconds: null,
    openIncidents: 1,
    lastSentAt: null,
  },
};

const INCIDENT = {
  id: "3f2a9c1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  company: null,
  severity: "error",
  service: "ai",
  eventType: "ai.chat_provider_failed",
  detailCode: "http_529",
  summary: "The AI chat provider (Claude) is failing repeatedly: errors, rate limits or timeouts.",
  correlationId: "req-1",
  status: "dead_letter",
  occurrenceCount: 12,
  firstSeenAt: "2026-12-14T07:00:00.000Z",
  lastSeenAt: "2026-12-14T07:50:00.000Z",
  resolvedAt: null,
  resolutionNote: null,
  alert: { status: "dead_letter", attempts: 8, nextAttemptAt: null, error: "http_502" },
};

/** Fake API: answers by path, so each test only says what differs. */
function stubApi(
  routes: {
    health?: () => Promise<Response>;
    me?: () => Promise<Response>;
    extra?: Record<string, () => Response>;
  } = {},
) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    for (const [suffix, respond] of Object.entries(routes.extra ?? {})) {
      if (url.endsWith(suffix)) return Promise.resolve(respond());
    }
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

    it("shows HR the month's allowance, seats and dashboard at /usage, without any rand cost", async () => {
      stubApi({
        extra: {
          "/company/usage": () => jsonResponse(USAGE),
          "/company/dashboard": () => jsonResponse(DASHBOARD),
        },
      });
      renderWithAuth(<App />, { path: "/usage" });
      expect(await screen.findByRole("heading", { level: 1, name: "Usage" })).toBeInTheDocument();
      expect(screen.getByText(/Essential plan · Trial/)).toBeInTheDocument();
      expect(
        screen.getByText("Your company has used over 80% of this month’s AI allowance"),
      ).toBeInTheDocument();
      expect(screen.getByText("of 50 · 3 invitations pending")).toBeInTheDocument();
      expect(screen.getByText("Used (850,12)")).toBeInTheDocument(); // South African decimal comma
      expect(await screen.findByText("Document ready to search")).toBeInTheDocument();
      expect(screen.getByRole("list", { name: /AI units per day/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /1 Dec: 120,5 units/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Show as table" }));
      expect(screen.getByRole("table", { name: /AI units per day/ })).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/\bR\s?\d|ZAR|\b[Cc]ost/);
      expect(screen.queryByText("Coming soon")).not.toBeInTheDocument();
    });

    it("warns admins and HR on the home page when the allowance is nearly used", async () => {
      stubApi({
        extra: {
          "/company/entitlements": () =>
            jsonResponse({ features: FEATURES, aiAvailable: true, level: "warning" }),
        },
      });
      renderWithAuth(<App />, { path: "/" });
      expect(
        await screen.findByText("Your company has used over 80% of this month’s AI allowance"),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "See usage" })).toHaveAttribute("href", "/usage");
    });

    it("hides Usage and Platform from employees", async () => {
      stubApi({
        me: () => Promise.resolve(jsonResponse(meResponse([membership("A", { role: "employee" })]))),
      });
      renderWithAuth(<App />, { path: "/" });
      const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
      expect(await within(sidebar).findByRole("link", { name: "HR assistant" })).toBeInTheDocument();
      expect(within(sidebar).queryByRole("link", { name: /Usage/ })).not.toBeInTheDocument();
      expect(within(sidebar).queryByRole("link", { name: /Platform/ })).not.toBeInTheDocument();
    });

    it("shows OwenTech platform admins every company's totals and the cost guardrail", async () => {
      stubApi({
        me: () =>
          Promise.resolve(
            jsonResponse(meResponse([membership("A", { role: "hr_manager" })], { isPlatformAdmin: true })),
          ),
        extra: {
          "/platform/usage": () => jsonResponse(PLATFORM),
          "/platform/health": () => jsonResponse(HEALTH),
          "/platform/incidents?status=open": () => jsonResponse({ incidents: [INCIDENT] }),
        },
      });
      renderWithAuth(<App />, { path: "/platform" });
      const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
      expect(within(sidebar).getByRole("link", { name: /Platform/ })).toHaveAttribute("href", "/platform");
      expect(await screen.findByRole("heading", { level: 1, name: "Platform" })).toBeInTheDocument();
      const table = screen.getByRole("table");
      expect(within(table).getByRole("rowheader", { name: "Acacia Logistics" })).toBeInTheDocument();
      expect(within(table).getByText("21.7% · over guardrail")).toBeInTheDocument();
      fireEvent.click(within(table).getByRole("button", { name: "Manage" }));
      expect(await screen.findByRole("heading", { name: "Manage Acacia Logistics" })).toBeInTheDocument();
    });

    it("shows platform admins incidents, alert delivery and the resolve flow", async () => {
      const fetchMock = stubApi({
        me: () =>
          Promise.resolve(
            jsonResponse(meResponse([membership("A", { role: "hr_manager" })], { isPlatformAdmin: true })),
          ),
        extra: {
          "/platform/usage": () => jsonResponse(PLATFORM),
          "/platform/health": () => jsonResponse(HEALTH),
          "/platform/incidents?status=open": () => jsonResponse({ incidents: [INCIDENT] }),
          "/resolve": () => new Response(null, { status: 204 }),
          "/retry-alert": () => new Response(null, { status: 204 }),
        },
      });
      renderWithAuth(<App />, { path: "/platform" });
      const card = (await screen.findByRole("heading", { name: "Incidents" })).closest("section")!;
      expect(await within(card).findByText(/Claude\) is failing repeatedly/)).toBeInTheDocument();
      // Severity in words (not colour alone), and the undelivered alert.
      expect(within(card).getByText("Error")).toBeInTheDocument();
      expect(within(card).getByText("Alert: Not delivered")).toBeInTheDocument();
      expect(
        screen.getByText(
          "Alerts aren’t set up: they wait here until the n8n webhook settings are added (see n8n/README.md).",
        ),
      ).toBeInTheDocument();
      expect(screen.getByText("1 alert couldn’t be delivered: see Incidents below.")).toBeInTheDocument();

      fireEvent.click(within(card).getByRole("button", { name: "Send again" }));
      expect(await within(card).findByText("The alert will be sent again.")).toBeInTheDocument();

      fireEvent.click(within(card).getByRole("button", { name: "Resolve" }));
      const submit = within(card).getByRole("button", { name: "Mark resolved" });
      expect(submit).toBeDisabled(); // a note is required
      fireEvent.change(within(card).getByLabelText(/What fixed it/), {
        target: { value: "Anthropic outage ended" },
      });
      fireEvent.click(submit);
      expect(await within(card).findByText("Incident resolved.")).toBeInTheDocument();
      const call = (fetchMock.mock.calls as unknown as [RequestInfo | URL, RequestInit][]).find(([u]) =>
        String(u).endsWith("/resolve"),
      );
      expect(JSON.parse(String(call![1].body))).toEqual({ note: "Anthropic outage ended" });
    });
  });
});
