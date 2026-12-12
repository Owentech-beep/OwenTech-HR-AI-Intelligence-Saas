import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { COMPANY_SELECTION_HEADER } from "@owentech/shared";
import { MePage } from "./MePage";
import { getSelectedCompanyId, setSelectedCompanyId } from "../lib/companySelection";
import { IDS, jsonResponse, meResponse, membership, renderWithAuth } from "../test/renderWithAuth";

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("MePage", () => {
  beforeEach(() => window.localStorage.clear());

  it("shows a loading state first", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderWithAuth(<MePage />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your account…");
  });

  it("shows the empty state when the user has no memberships", async () => {
    stubFetch(jsonResponse(meResponse([])));
    renderWithAuth(<MePage />);
    expect(await screen.findByText("You haven’t been added to a company yet")).toBeInTheDocument();
    expect(screen.getByText("Thandi Test")).toBeInTheDocument();
    expect(screen.getByText("thandi@example.test")).toBeInTheDocument();
    expect(screen.queryByLabelText("Active company")).not.toBeInTheDocument();
  });

  it("shows one membership with company, role and status and no switcher", async () => {
    stubFetch(jsonResponse(meResponse([membership("A", { role: "hr_manager" })])));
    renderWithAuth(<MePage />);
    const list = await screen.findByRole("list");
    expect(within(list).getByText("Acacia Logistics")).toBeInTheDocument();
    expect(within(list).getByText("HR manager")).toBeInTheDocument();
    expect(within(list).getByText("Active")).toBeInTheDocument();
    expect(screen.queryByLabelText("Active company")).not.toBeInTheDocument();
  });

  it("shows a switcher for many memberships and stores the choice", async () => {
    stubFetch(jsonResponse(meResponse([membership("A"), membership("B", { role: "company_admin" })])));
    renderWithAuth(<MePage />);
    const select = await screen.findByLabelText("Active company");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Company admin")).toBeInTheDocument();

    fireEvent.change(select, { target: { value: IDS.companyB } });

    expect(getSelectedCompanyId()).toBe(IDS.companyB);
    expect(select).toHaveValue(IDS.companyB);
    const active = screen.getAllByRole("listitem").find((li) => li.getAttribute("aria-current") === "true");
    expect(active).toHaveTextContent("Baobab Retail");
  });

  it("sends the saved selection header and keeps a valid saved choice", async () => {
    setSelectedCompanyId(IDS.companyA);
    const fetchMock = stubFetch(jsonResponse(meResponse([membership("A"), membership("B")])));
    renderWithAuth(<MePage />);
    expect(await screen.findByLabelText("Active company")).toHaveValue(IDS.companyA);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)[COMPANY_SELECTION_HEADER]).toBe(IDS.companyA);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-access-token");
  });

  it("forgets a saved company the user no longer belongs to", async () => {
    setSelectedCompanyId("9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b");
    stubFetch(jsonResponse(meResponse([membership("A"), membership("B")])));
    renderWithAuth(<MePage />);
    expect(await screen.findByLabelText("Active company")).toHaveValue("");
    expect(getSelectedCompanyId()).toBeNull();
  });

  it("clears a rejected selection and retries once on TENANT_MISMATCH", async () => {
    setSelectedCompanyId(IDS.companyB);
    const fetchMock = stubFetch(
      jsonResponse({ error: { code: "TENANT_MISMATCH", message: "No", requestId: "r1" } }, 403),
      jsonResponse(meResponse([membership("A")])),
    );
    renderWithAuth(<MePage />);
    expect(await screen.findByText("Acacia Logistics")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect((retryInit.headers as Record<string, string>)[COMPANY_SELECTION_HEADER]).toBeUndefined();
    expect(getSelectedCompanyId()).toBeNull();
  });

  it("shows a banner when a company is suspended", async () => {
    stubFetch(jsonResponse(meResponse([membership("A", { status: "suspended" })])));
    renderWithAuth(<MePage />);
    expect(await screen.findByText("Acacia Logistics is suspended")).toBeInTheDocument();
    expect(screen.getByText(/workspace is paused/)).toBeInTheDocument();
  });

  it("shows a banner when a company is cancelled", async () => {
    stubFetch(jsonResponse(meResponse([membership("A"), membership("B", { status: "cancelled" })])));
    renderWithAuth(<MePage />);
    expect(await screen.findByText("Baobab Retail is cancelled")).toBeInTheDocument();
    expect(screen.queryByText("Acacia Logistics is suspended")).not.toBeInTheDocument();
  });

  it("shows an error with the request reference and retries", async () => {
    stubFetch(
      jsonResponse({ error: { code: "INTERNAL_ERROR", message: "x", requestId: "req-42" } }, 500),
      jsonResponse(meResponse([])),
    );
    renderWithAuth(<MePage />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn’t load your account");
    expect(alert).toHaveTextContent("req-42");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("You haven’t been added to a company yet")).toBeInTheDocument();
  });

  it("asks the user to sign in again on UNAUTHENTICATED", async () => {
    stubFetch(jsonResponse({ error: { code: "UNAUTHENTICATED", message: "x", requestId: "r" } }, 401));
    const { auth } = renderWithAuth(<MePage />);
    expect(await screen.findByText("Your session has ended")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(auth.signOut).toHaveBeenCalled();
  });

  it("shows the over-quota state", async () => {
    stubFetch(jsonResponse({ error: { code: "QUOTA_EXCEEDED", message: "x", requestId: "r" } }, 429));
    renderWithAuth(<MePage />);
    expect(await screen.findByText("Usage limit reached")).toBeInTheDocument();
  });

  it("shows the forbidden state", async () => {
    stubFetch(jsonResponse({ error: { code: "FORBIDDEN", message: "x", requestId: "r" } }, 403));
    renderWithAuth(<MePage />);
    expect(await screen.findByText("You don’t have access to this")).toBeInTheDocument();
  });
});
