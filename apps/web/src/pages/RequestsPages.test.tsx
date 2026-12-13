import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { vi } from "vitest";
import type { CompanyRole, HrRequestDetail, HrRequestSummary } from "@owentech/shared";
import { RequestsPage } from "./RequestsPage";
import { NewRequestPage, prefillFromQuestion } from "./NewRequestPage";
import { RequestDetailPage } from "./RequestDetailPage";
import { WorkspaceContext } from "../workspace/WorkspaceContext";
import { IDS, jsonResponse, meResponse, membership, renderWithAuth } from "../test/renderWithAuth";

// Synthetic test data only.
const REQ = "5e6f7a8b-9c0d-4e5f-8a6b-7c8d9e0f1a2b";
const HR_ID = "6f7a8b9c-0d1e-4f6a-9b7c-8d9e0f1a2b3c";
const MSG = "7a8b9c0d-1e2f-4a7b-8c8d-9e0f1a2b3c4d";
const NOW = "2026-12-14T08:00:00.000Z";

const summary = (over: Partial<HrRequestSummary> = {}): HrRequestSummary => ({
  id: REQ,
  number: 7,
  subject: "Leave balance question",
  category: "leave",
  priority: "normal",
  status: "open",
  source: "employee_portal",
  requester: { userId: IDS.user, name: "Thandi Test" },
  assignee: null,
  dueAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  resolvedAt: null,
  commentCount: 0,
  ...over,
});

const detail = (
  over: Partial<HrRequestDetail["request"]> = {},
  rest: Partial<Omit<HrRequestDetail, "request">> = {},
): HrRequestDetail => ({
  request: {
    ...summary(),
    description: "How many days do I have left?",
    conversationId: null,
    firstResponseAt: null,
    closedAt: null,
    ...over,
  },
  comments: [],
  can: { manage: false, comment: true, withdraw: true, replyReopens: false },
  ...rest,
});

type Handler = (body: unknown) => Response | Promise<Response>;

function stubApi(routes: Record<string, Handler | Handler[]>) {
  const queues = new Map(Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname.replace(/^.*\/api\/v1/, "");
      const key = `${init?.method ?? "GET"} ${path}${url.search}`;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ key, body });
      const entry = queues.get(key) ?? queues.get(`${init?.method ?? "GET"} ${path}`);
      const handler = Array.isArray(entry) ? entry.shift() : entry;
      return handler
        ? handler(body)
        : jsonResponse({ error: { code: "RESOURCE_NOT_FOUND", message: key, requestId: "r" } }, 404);
    }),
  );
  return calls;
}

function render(
  ui: React.ReactElement,
  {
    role = "employee" as CompanyRole,
    path = "/requests",
    state,
  }: { role?: CompanyRole; path?: string; state?: unknown } = {},
) {
  const active = membership("A", { role });
  return renderWithAuth(
    <WorkspaceContext
      value={{ state: { kind: "ready", me: meResponse([active]), active }, reload: () => {} }}
    >
      <Routes>
        <Route path="requests" element={ui} />
        <Route path="requests/new" element={ui} />
        <Route path="requests/:requestId" element={ui} />
      </Routes>
    </WorkspaceContext>,
    {
      path: (state
        ? { pathname: path.split("?")[0], search: path.includes("?") ? `?${path.split("?")[1]}` : "", state }
        : path) as string,
    },
  );
}

describe("RequestsPage", () => {
  it("shows an employee their own requests, with no HR controls", async () => {
    stubApi({
      "GET /hr-requests": () => jsonResponse({ requests: [summary({ commentCount: 2 })], nextCursor: null }),
    });
    render(<RequestsPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "My HR requests" })).toBeInTheDocument();
    const card = await screen.findByRole("article", { name: "Request #7" });
    expect(within(card).getByText("Leave balance question")).toBeInTheDocument();
    expect(within(card).getByText("Waiting for HR")).toBeInTheDocument();
    expect(within(card).getByRole("link")).toHaveAttribute("href", `/requests/${REQ}`);
    expect(screen.queryByLabelText("Assigned to")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "View" })).not.toBeInTheDocument();
  });

  it("lets an employee switch to closed requests", async () => {
    const calls = stubApi({
      "GET /hr-requests": () => jsonResponse({ requests: [], nextCursor: null }),
      "GET /hr-requests?status=closed": () => jsonResponse({ requests: [], nextCursor: null }),
    });
    render(<RequestsPage />);
    expect(await screen.findByText("No active requests")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    expect(await screen.findByText("No closed requests")).toBeInTheDocument();
    expect(calls.map((c) => c.key)).toContain("GET /hr-requests?status=closed");
  });

  it("gives HR filters and a board where cards move through a status menu", async () => {
    const calls = stubApi({
      "GET /hr-requests": () =>
        jsonResponse({
          requests: [summary(), summary({ id: MSG, number: 8, status: "in_progress", priority: "urgent" })],
          nextCursor: null,
        }),
      "GET /hr-requests?assignee=unassigned": () => jsonResponse({ requests: [summary()], nextCursor: null }),
      "GET /hr-requests/assignees": () =>
        jsonResponse({ assignees: [{ userId: HR_ID, name: "Hlengiwe HR" }] }),
      [`PATCH /hr-requests/${REQ}`]: () => jsonResponse({ request: summary({ status: "triaged" }) }),
    });
    render(<RequestsPage />, { role: "hr_manager" });
    expect(await screen.findByRole("heading", { level: 1, name: "HR requests" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Hlengiwe HR" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    const open = screen.getByRole("region", { name: /^Open/ });
    expect(within(open).getByRole("article", { name: "Request #7" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: /^In progress/ })).getByText("Urgent priority"),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Move request #7 to" }), {
      target: { value: "triaged" },
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: /^Triaged/ })).getByRole("article", { name: "Request #7" }),
      ).toBeInTheDocument(),
    );
    expect(calls.find((c) => c.key === `PATCH /hr-requests/${REQ}`)!.body).toEqual({ status: "triaged" });

    fireEvent.change(screen.getByLabelText("Assigned to"), { target: { value: "unassigned" } });
    await waitFor(() => expect(calls.map((c) => c.key)).toContain("GET /hr-requests?assignee=unassigned"));
  });

  it("lets a company admin switch request emails off", async () => {
    const calls = stubApi({
      "GET /hr-requests": () => jsonResponse({ requests: [], nextCursor: null }),
      "GET /hr-requests/assignees": () => jsonResponse({ assignees: [] }),
      "GET /company": () => jsonResponse(company(true)),
      "PATCH /company": () => jsonResponse(company(false)),
    });
    render(<RequestsPage />, { role: "company_admin" });
    const toggle = await screen.findByRole("switch", { name: "Email notifications" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(calls.find((c) => c.key === "PATCH /company")!.body).toEqual({ hrRequestEmails: false });
  });
});

function company(hrRequestEmails: boolean) {
  return {
    id: IDS.companyA,
    name: "Acacia Logistics",
    slug: "acacia-logistics",
    status: "active",
    timezone: "Africa/Johannesburg",
    planCode: null,
    hrManagersCanInvite: true,
    hrRequestEmails,
  };
}

describe("NewRequestPage", () => {
  it("pre-fills from the assistant question and links the answer", async () => {
    const calls = stubApi({
      "POST /hr-requests": () =>
        jsonResponse({ request: summary({ source: "assistant" }), existing: false }, 201),
      [`GET /hr-requests/${REQ}`]: () => jsonResponse(detail({ source: "assistant" })),
    });
    render(<NewRequestPage />, {
      path: `/requests/new?from=${MSG}`,
      state: { question: "Can I buy extra leave days?" },
    });
    expect(screen.getByLabelText("Title")).toHaveValue("Can I buy extra leave days?");
    expect(screen.getByText("From your HR assistant conversation")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send to HR" }));
    expect(await screen.findByText("Choose the closest category.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to HR" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /hr-requests")).toBe(true));
    expect(calls.find((c) => c.key === "POST /hr-requests")!.body).toMatchObject({
      subject: "Can I buy extra leave days?",
      category: "leave",
      sourceMessageId: MSG,
    });
  });

  it("shows the server's message when an ID number is included", async () => {
    stubApi({
      "POST /hr-requests": () =>
        jsonResponse(
          { error: { code: "VALIDATION_FAILED", message: "Please remove the ID number.", requestId: "r" } },
          400,
        ),
    });
    render(<NewRequestPage />, { path: "/requests/new" });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My details" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to HR" }));
    expect(await screen.findByText("Please remove the ID number.")).toBeInTheDocument();
  });

  it("builds a short subject and a quoted description", () => {
    const p = prefillFromQuestion("x".repeat(200));
    expect(p.subject).toHaveLength(150);
    expect(prefillFromQuestion(undefined)).toEqual({ subject: "", description: "" });
  });
});

describe("RequestDetailPage", () => {
  it("shows the thread as text, lets the employee reply and withdraw", async () => {
    const payload = '<img src=x onerror="alert(1)"><b>bold</b>';
    const calls = stubApi({
      [`GET /hr-requests/${REQ}`]: [
        () =>
          jsonResponse(
            detail(
              {
                subject: payload,
                description: payload,
                conversationId: "8b9c0d1e-2f3a-4b8c-9d9e-0f1a2b3c4d5e",
              },
              {
                comments: [
                  {
                    id: MSG,
                    author: { userId: HR_ID, name: "Hlengiwe HR" },
                    fromHr: true,
                    body: payload,
                    createdAt: NOW,
                  },
                ],
              },
            ),
          ),
        () => jsonResponse(detail()),
        () =>
          jsonResponse(
            detail(
              { status: "closed" },
              { can: { manage: false, comment: false, withdraw: false, replyReopens: false } },
            ),
          ),
      ],
      [`POST /hr-requests/${REQ}/comments`]: () =>
        jsonResponse(
          {
            comment: {
              id: MSG,
              author: { userId: IDS.user, name: "Thandi Test" },
              fromHr: false,
              body: "Thank you",
              createdAt: NOW,
            },
            request: summary({ commentCount: 1 }),
          },
          201,
        ),
      [`PATCH /hr-requests/${REQ}`]: () => jsonResponse({ request: summary({ status: "closed" }) }),
    });
    const { container } = render(<RequestDetailPage />, { path: `/requests/${REQ}` });

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(payload);
    expect(container.querySelector("img, b")).toBeNull();
    expect(screen.getByText("Hlengiwe HR")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the assistant conversation" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Handle this request" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Your reply"), { target: { value: "Thank you" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(screen.getByLabelText("Your reply")).toHaveValue(""));
    expect(calls.find((c) => c.key === `POST /hr-requests/${REQ}/comments`)!.body).toEqual({
      body: "Thank you",
    });

    fireEvent.click(await screen.findByRole("button", { name: "Withdraw request" }));
    const confirm = screen.getByRole("button", { name: "Withdraw request" });
    await waitFor(() => expect(confirm).toBeEnabled()); // the reply finishes sending first
    fireEvent.click(confirm);
    expect(await screen.findByText(/This request is closed/)).toBeInTheDocument();
    expect(calls.find((c) => c.key === `PATCH /hr-requests/${REQ}`)!.body).toEqual({ status: "closed" });
  });

  it("gives HR the handling panel with only valid next statuses", async () => {
    const calls = stubApi({
      [`GET /hr-requests/${REQ}`]: () =>
        jsonResponse(
          detail(
            { status: "triaged" },
            { can: { manage: true, comment: true, withdraw: false, replyReopens: false } },
          ),
        ),
      "GET /hr-requests/assignees": () =>
        jsonResponse({ assignees: [{ userId: HR_ID, name: "Hlengiwe HR" }] }),
      [`PATCH /hr-requests/${REQ}`]: () => jsonResponse({ request: summary() }),
    });
    render(<RequestDetailPage />, { path: `/requests/${REQ}`, role: "hr_manager" });
    const panel = await screen.findByRole("complementary", { name: "Handle this request" });
    const status = within(panel).getByLabelText("Status");
    expect(
      within(status)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Triaged", "In progress", "Waiting for employee", "Resolved", "Closed"]);
    expect(await within(panel).findByRole("option", { name: "Hlengiwe HR" })).toBeInTheDocument();
    fireEvent.change(within(panel).getByLabelText("Assigned to"), { target: { value: HR_ID } });
    await waitFor(() => expect(calls.some((c) => c.key === `PATCH /hr-requests/${REQ}`)).toBe(true));
    expect(calls.find((c) => c.key === `PATCH /hr-requests/${REQ}`)!.body).toEqual({
      assignedToUserId: HR_ID,
    });
    expect(screen.queryByRole("button", { name: "Withdraw request" })).not.toBeInTheDocument();
  });

  it("says when a request can't be found", async () => {
    stubApi({});
    render(<RequestDetailPage />, { path: `/requests/${REQ}` });
    expect(await screen.findByText(/This request wasn’t found/)).toBeInTheDocument();
  });
});
