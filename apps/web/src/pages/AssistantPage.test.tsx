import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { vi } from "vitest";
import { ErrorCode, type ChatMessage, type Citation, type ConversationSummary } from "@owentech/shared";
import { AssistantPage, EXAMPLE_QUESTIONS } from "./AssistantPage";
import { jsonResponse, renderWithAuth } from "../test/renderWithAuth";

// Synthetic test data only.
const CONV_ID = "5e6f7a8b-9c0d-4e5f-8a6b-7c8d9e0f1a2b";
const USER_MSG = "6f7a8b9c-0d1e-4f6a-9b7c-8d9e0f1a2b3c";
const BOT_MSG = "7a8b9c0d-1e2f-4a7b-8c8d-9e0f1a2b3c4d";
const DOC_ID = "8b9c0d1e-2f3a-4b8c-9d9e-0f1a2b3c4d5e";
const NOW = "2026-12-13T09:00:00.000Z";

const conversation = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: CONV_ID,
  title: "How many days of annual leave do I get?",
  status: "active",
  lastMessageAt: NOW,
  createdAt: NOW,
  ...over,
});

const citation = (over: Partial<Citation> = {}): Citation => ({
  label: "S1",
  documentId: DOC_ID,
  documentTitle: "Leave policy",
  documentVersion: 2,
  sectionTitle: "Annual leave",
  pageNumber: 3,
  snippet: "Full-time employees receive 15 working days of annual leave per cycle.",
  fromEarlierVersion: false,
  ...over,
});

const userMessage = (content: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: USER_MSG,
  role: "user",
  content,
  status: "complete",
  clientMessageId: "9c0d1e2f-3a4b-4c9d-8e0f-1a2b3c4d5e6f",
  replyToId: null,
  outcome: null,
  abstainReason: null,
  suggestHrContact: false,
  citations: [],
  feedback: null,
  createdAt: NOW,
  ...over,
});

const assistantMessage = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: BOT_MSG,
  role: "assistant",
  content: "You get 15 working days of annual leave per cycle [S1].",
  status: "complete",
  clientMessageId: null,
  replyToId: USER_MSG,
  outcome: "answered",
  abstainReason: null,
  suggestHrContact: false,
  citations: [citation()],
  feedback: null,
  createdAt: NOW,
  ...over,
});

const apiError = (status: number, code: string, message = "x") =>
  jsonResponse({ error: { code, message, requestId: "req-1" } }, status);

type Handler = (body: unknown) => Response | Promise<Response>;

const ALL_FEATURES = {
  assistant: true,
  knowledge: true,
  hr_requests: true,
  email_notifications: true,
  usage_dashboard: true,
};
const entitlements = (level: "ok" | "warning" | "exhausted") => () =>
  jsonResponse({ features: ALL_FEATURES, aiAvailable: level !== "exhausted", level });

/** Routes fetch calls by "METHOD path-suffix". Unknown calls fail the test loudly with a 404. */
function stubApi(routes: Record<string, Handler | Handler[]> = {}) {
  const queues = new Map(Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  const defaults: Record<string, Handler> = {
    "GET /assistant/status": () => jsonResponse({ available: true }),
    "GET /company/entitlements": entitlements("ok"),
    "GET /conversations": () => jsonResponse({ conversations: [], nextCursor: null }),
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const key = `${init?.method ?? "GET"} ${url.pathname.replace(/^.*\/api\/v1/, "")}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const entry = queues.get(key);
    const handler = Array.isArray(entry) ? entry.shift() : (entry ?? defaults[key]);
    return handler ? handler(body) : jsonResponse({ error: { code: "NOT_FOUND", message: key } }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage(path = "/assistant") {
  return renderWithAuth(
    <Routes>
      <Route path="assistant/:conversationId?" element={<AssistantPage />} />
    </Routes>,
    { path },
  );
}

const questionBox = () => screen.findByRole("textbox", { name: "Your question" });

async function ask(text: string) {
  const box = await questionBox();
  await waitFor(() => expect(box).toBeEnabled());
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send question" }));
}

describe("AssistantPage", () => {
  it("shows the empty state with example questions and the safety note", async () => {
    stubApi();
    renderPage();
    expect(await screen.findByText("What would you like to know?")).toBeInTheDocument();
    expect(screen.getByText(/can’t make HR decisions/)).toBeInTheDocument();

    const examples = screen.getByRole("list", { name: "Example questions" });
    fireEvent.click(within(examples).getByRole("button", { name: EXAMPLE_QUESTIONS[0] }));
    expect(await questionBox()).toHaveValue(EXAMPLE_QUESTIONS[0]);
  });

  it("explains when the assistant isn't available yet and disables the question box", async () => {
    stubApi({ "GET /assistant/status": () => jsonResponse({ available: false }) });
    renderPage();
    expect(await screen.findByText("The assistant isn’t available yet")).toBeInTheDocument();
    expect(await questionBox()).toBeDisabled();
  });

  it("pauses the assistant and points to HR requests when the month's allowance is used up", async () => {
    stubApi({ "GET /company/entitlements": entitlements("exhausted") });
    renderPage();
    expect(await screen.findByText("This month’s AI allowance is used up")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an HR request" })).toHaveAttribute(
      "href",
      "/requests/new",
    );
    expect(await questionBox()).toBeDisabled();
  });

  it("switches to the paused state when the server says the allowance ran out mid-month", async () => {
    stubApi({
      "POST /conversations": () => jsonResponse({ conversation: conversation() }, 201),
      [`POST /conversations/${CONV_ID}/messages`]: () => apiError(402, "AI_ALLOWANCE_EXHAUSTED"),
    });
    renderPage();
    await ask("How many leave days do I get?");
    expect(await screen.findByText(/raise an HR request\.$/)).toBeInTheDocument();
    expect(screen.getByText("This month’s AI allowance is used up")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(await questionBox()).toBeDisabled();
  });

  it("starts a conversation, shows the pending state, then the answer with its source", async () => {
    let answer!: (r: Response) => void;
    const fetchMock = stubApi({
      "POST /conversations": () => jsonResponse({ conversation: conversation() }, 201),
      [`POST /conversations/${CONV_ID}/messages`]: () =>
        new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderPage();
    await ask("How many days of annual leave do I get?");

    expect(await screen.findByText("Searching your HR documents…")).toBeInTheDocument();
    expect(await questionBox()).toBeDisabled();

    answer(
      jsonResponse({
        conversation: conversation(),
        userMessage: userMessage("How many days of annual leave do I get?"),
        assistantMessage: assistantMessage(),
      }),
    );

    const card = await screen.findByRole("article", { name: "Answer from the HR assistant" });
    expect(within(card).getByText(/You get 15 working days/)).toBeInTheDocument();
    expect(screen.queryByText("Searching your HR documents…")).not.toBeInTheDocument();

    // The [S1] marker is a chip that opens the cited passage.
    const chip = within(card).getByRole("button", { name: "Source 1: Leave policy" });
    expect(within(card).getByText(/15 working days of annual leave per cycle\./)).not.toBeVisible();
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    expect(within(card).getByText(/15 working days of annual leave per cycle\./)).toBeVisible();
    expect(within(card).getByText("Annual leave · page 3")).toBeInTheDocument();

    // The question went with a client message id (idempotent retries).
    const send = fetchMock.mock.calls.find(([, init]) =>
      String(init?.body ?? "").includes("clientMessageId"),
    );
    expect(JSON.parse(String(send![1]!.body))).toMatchObject({
      content: "How many days of annual leave do I get?",
      clientMessageId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it("shows an abstention calmly, with a link to a pre-filled HR request", async () => {
    stubApi({
      [`GET /conversations/${CONV_ID}`]: () =>
        jsonResponse({
          conversation: conversation(),
          messages: [
            userMessage("Should I be dismissed for being late?"),
            assistantMessage({
              content: "I can’t make this decision. Please speak to HR.",
              outcome: "abstained",
              abstainReason: "hr_decision",
              suggestHrContact: true,
              citations: [],
            }),
          ],
        }),
    });
    renderPage(`/assistant/${CONV_ID}`);

    const card = await screen.findByRole("article", { name: "The assistant couldn’t answer" });
    expect(within(card).getByText("This is a decision for HR, not for the assistant.")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Create HR request" })).toHaveAttribute(
      "href",
      `/requests/new?from=${BOT_MSG}`,
    );
  });

  it("renders HTML in answers and sources as plain text", async () => {
    const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    stubApi({
      [`GET /conversations/${CONV_ID}`]: () =>
        jsonResponse({
          conversation: conversation({ title: payload }),
          messages: [
            userMessage(payload),
            assistantMessage({
              content: `Leave is <b>15</b> days ${payload} [S1]`,
              citations: [citation({ documentTitle: payload, snippet: payload })],
            }),
          ],
        }),
    });
    const { container } = renderPage(`/assistant/${CONV_ID}`);

    const card = await screen.findByRole("article", { name: "Answer from the HR assistant" });
    expect(within(card).getByText(/Leave is <b>15<\/b> days/)).toBeInTheDocument();
    expect(container.querySelector("img, script, b")).toBeNull();
  });

  it("keeps the question and offers a retry with the same id when the assistant is busy", async () => {
    const sends: unknown[] = [];
    stubApi({
      "POST /conversations": () => jsonResponse({ conversation: conversation() }, 201),
      [`POST /conversations/${CONV_ID}/messages`]: [
        (body) => {
          sends.push(body);
          return apiError(
            503,
            ErrorCode.SERVICE_UNAVAILABLE,
            "The assistant is busy. Try again in a minute.",
          );
        },
        (body) => {
          sends.push(body);
          return jsonResponse({
            conversation: conversation(),
            userMessage: userMessage("What are the working hours?"),
            assistantMessage: assistantMessage(),
          });
        },
      ],
    });
    renderPage();
    await ask("What are the working hours?");

    expect(await screen.findByText("The assistant is busy. Try again in a minute.")).toBeInTheDocument();
    expect(screen.getByText("What are the working hours?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("article", { name: "Answer from the HR assistant" })).toBeInTheDocument();
    expect(sends).toHaveLength(2);
    expect((sends[1] as { clientMessageId: string }).clientMessageId).toBe(
      (sends[0] as { clientMessageId: string }).clientMessageId,
    );
  });

  it("saves feedback and asks for an optional reason on not helpful", async () => {
    const feedback: unknown[] = [];
    stubApi({
      [`GET /conversations/${CONV_ID}`]: () =>
        jsonResponse({ conversation: conversation(), messages: [userMessage("Leave?"), assistantMessage()] }),
      [`POST /messages/${BOT_MSG}/feedback`]: (body) => {
        feedback.push(body);
        const b = body as { rating: string; reason?: string | null };
        return jsonResponse({ messageId: BOT_MSG, feedback: { rating: b.rating, reason: b.reason ?? null } });
      },
    });
    renderPage(`/assistant/${CONV_ID}`);

    fireEvent.click(await screen.findByRole("button", { name: "Not helpful" }));
    const reasons = await screen.findByRole("group", { name: "What was wrong? (optional)" });
    fireEvent.click(within(reasons).getByRole("button", { name: "Not relevant" }));

    expect(await screen.findByText("Thanks for the feedback.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not helpful" })).toHaveAttribute("aria-pressed", "true");
    expect(feedback).toEqual([
      { rating: "not_helpful", reason: null },
      { rating: "not_helpful", reason: "not_relevant" },
    ]);
  });

  it("says a conversation wasn't found when it belongs to someone else (404)", async () => {
    stubApi({
      [`GET /conversations/${CONV_ID}`]: () => apiError(404, ErrorCode.RESOURCE_NOT_FOUND, "Not found"),
    });
    renderPage(`/assistant/${CONV_ID}`);
    expect(await screen.findByText(/This conversation wasn’t found/)).toBeInTheDocument();
    expect(await questionBox()).toBeDisabled();
  });

  it("lists the person's conversations", async () => {
    stubApi({
      "GET /conversations": () =>
        jsonResponse({ conversations: [conversation({ title: "Working hours" })], nextCursor: null }),
    });
    renderPage();
    const nav = await screen.findByRole("navigation", { name: "Your conversations" });
    expect(await within(nav).findByRole("link", { name: /Working hours/ })).toHaveAttribute(
      "href",
      `/assistant/${CONV_ID}`,
    );
  });
});
