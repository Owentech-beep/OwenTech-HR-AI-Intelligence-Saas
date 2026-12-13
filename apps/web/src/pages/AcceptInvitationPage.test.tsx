import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { vi } from "vitest";
import type { InvitationPreview } from "@owentech/shared";
import { AcceptInvitationPage } from "./AcceptInvitationPage";
import { getSelectedCompanyId } from "../lib/companySelection";
import { readFlash } from "../lib/landing";
import { fakeAuth, IDS, jsonResponse, renderWithAuth } from "../test/renderWithAuth";

const INVITE_ID = "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11";
const PATH = `/accept-invitation?invitationId=${INVITE_ID}`;

function preview(overrides: Partial<InvitationPreview> = {}): InvitationPreview {
  return {
    invitationId: INVITE_ID,
    companyName: "Acacia Logistics",
    role: "hr_manager",
    status: "pending",
    expiresAt: "2026-12-19T10:00:00.000Z",
    acceptedByMe: false,
    alreadyMember: false,
    ...overrides,
  };
}

const envelope = (code: string, status: number) =>
  jsonResponse({ error: { code, message: "x", requestId: "req-123" } }, status);

/** Shows where the page navigated to, and the flash message it passed along. */
function Landing() {
  const flash = readFlash(useLocation().state);
  return (
    <div>
      <p>Account page</p>
      {flash ? <p>{`${flash.title} — ${flash.body}`}</p> : null}
    </div>
  );
}

function renderPage({ auth = fakeAuth(), path = PATH } = {}) {
  return renderWithAuth(
    <Routes>
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route path="/me" element={<Landing />} />
    </Routes>,
    { auth, path },
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("AcceptInvitationPage", () => {
  it("explains a link without a valid invitation id", () => {
    renderPage({ path: "/accept-invitation?invitationId=nope" });
    expect(screen.getByRole("heading", { name: "This invitation link isn’t complete" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks signed-out visitors to sign in, and brings them back to this invitation", async () => {
    const auth = fakeAuth({ status: "signedOut", user: null });
    renderPage({ auth });
    expect(screen.getByRole("heading", { name: "You’ve been invited" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Work email"), { target: { value: "lerato@acacia.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
    await screen.findByRole("heading", { name: "Check your email" });
    expect(auth.sendMagicLink).toHaveBeenCalledWith("lerato@acacia.example", PATH);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits for the session check", () => {
    renderPage({ auth: fakeAuth({ status: "loading", user: null }) });
    expect(screen.getByRole("status")).toHaveTextContent("Checking your session…");
  });

  it("shows the company, role and expiry, fetched without any company selection", async () => {
    window.localStorage.setItem("owentech.selectedCompanyId", IDS.companyB);
    fetchMock.mockResolvedValue(jsonResponse(preview()));
    renderPage();
    const heading = await screen.findByRole("heading", { name: "Join Acacia Logistics" });
    // Focus moves in an effect just after the heading renders; under load the two can land in separate ticks.
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText("HR manager")).toBeInTheDocument();
    expect(screen.getByText("19 December 2026")).toBeInTheDocument();
    expect(screen.getByText("thandi@example.test")).toBeInTheDocument();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(new RegExp(`/api/v1/invitations/${INVITE_ID}$`));
    expect(init.headers.Authorization).toBe("Bearer test-access-token");
    expect(init.headers["X-Company-Id"]).toBeUndefined();
  });

  it("accepts with the invitation id ONLY, selects the company and lands with a welcome message", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(preview()))
      .mockResolvedValueOnce(
        jsonResponse({ companyId: IDS.companyA, membershipId: IDS.membershipA, outcome: "created" }),
      );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));

    expect(await screen.findByText("Account page")).toBeInTheDocument();
    expect(
      screen.getByText("Welcome to Acacia Logistics — You’ve joined as HR manager."),
    ).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(String(url)).toMatch(/\/api\/v1\/invitations\/accept$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ invitationId: INVITE_ID }); // no role, no company
    expect(getSelectedCompanyId()).toBe(IDS.companyA);
  });

  it("disables the buttons while joining", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(preview())).mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));
    expect(screen.getByRole("button", { name: "Joining…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Not you? Sign out" })).toBeDisabled();
  });

  it("tells an existing member their role won't change", async () => {
    fetchMock.mockResolvedValue(jsonResponse(preview({ alreadyMember: true })));
    renderPage();
    expect(await screen.findByText("You’re already a member of Acacia Logistics")).toBeInTheDocument();
    expect(screen.getByText("Accepting won’t change your current role.")).toBeInTheDocument();
  });

  it.each([
    ["expired", "This invitation has expired", /expired on 19 December 2026/],
    ["revoked", "This invitation was withdrawn", /Acacia Logistics cancelled this invitation/],
    ["unavailable", "Acacia Logistics isn’t accepting new members right now", /workspace is paused/],
  ] as const)("shows a closed %s invitation without an accept button", async (status, heading, body) => {
    fetchMock.mockResolvedValue(jsonResponse(preview({ status })));
    renderPage();
    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).not.toBeInTheDocument();
  });

  it("an invitation already used by someone else cannot be used again", async () => {
    fetchMock.mockResolvedValue(jsonResponse(preview({ status: "accepted", acceptedByMe: false })));
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "This invitation has already been used" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("re-opening an invitation you accepted takes you to your workspace", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(preview({ status: "accepted", acceptedByMe: true, alreadyMember: true })),
      )
      .mockResolvedValueOnce(
        jsonResponse({ companyId: IDS.companyA, membershipId: IDS.membershipA, outcome: "already_accepted" }),
      );
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "You’ve already joined Acacia Logistics" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to your workspace" }));
    expect(await screen.findByText(/You’re a member of Acacia Logistics/)).toBeInTheDocument();
  });

  it("explains a different-email account and offers to sign out", async () => {
    fetchMock.mockResolvedValue(envelope("FORBIDDEN", 403));
    const { auth } = renderPage();
    expect(
      await screen.findByRole("heading", { name: "This invitation is for a different email address" }),
    ).toBeInTheDocument();
    expect(screen.getByText("thandi@example.test")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(auth.signOut).toHaveBeenCalled();
  });

  it("explains an unknown invitation", async () => {
    fetchMock.mockResolvedValue(envelope("RESOURCE_NOT_FOUND", 404));
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "We couldn’t find this invitation" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("shows the invitation's new state if it changed before accepting (e.g. it expired)", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(preview()))
      .mockResolvedValueOnce(envelope("RESOURCE_NOT_FOUND", 404))
      .mockResolvedValueOnce(jsonResponse(preview({ status: "expired" })));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));
    expect(await screen.findByRole("heading", { name: "This invitation has expired" })).toBeInTheDocument();
  });

  it("keeps the invitation on screen with a clear message when accepting is rate limited", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(preview()))
      .mockResolvedValueOnce(envelope("RATE_LIMITED", 429));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));
    expect(await screen.findByText("Too many attempts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  });

  it("offers a retry when the server can't be reached", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(preview()));
    renderPage();
    expect(await screen.findByRole("heading", { name: "We couldn’t reach the server" })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Join Acacia Logistics" })).toBeInTheDocument(),
    );
  });
});
