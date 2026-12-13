import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { ErrorCode } from "@owentech/shared";
import { KnowledgeSearchPanel } from "./KnowledgeSearchPanel";
import { jsonResponse, renderWithAuth } from "../test/renderWithAuth";

const RESULT = {
  chunkId: "00000000-0000-4000-8000-0000000000c1",
  documentId: "00000000-0000-4000-8000-0000000000d1",
  documentTitle: "Employee handbook",
  category: "employee_handbook",
  version: 2,
  pageNumber: 3,
  sectionTitle: "Annual leave",
  snippet: "Employees earn 15 working days of paid annual leave per year.",
  similarity: 0.601,
  keywordMatch: true,
};

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function ask(question: string) {
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
}

describe("KnowledgeSearchPanel", () => {
  beforeEach(() => window.localStorage.clear());

  it("sends only the question and shows matching passages with where they come from", async () => {
    const fetchMock = stubFetch(jsonResponse({ results: [RESULT], threshold: 0.35 }));
    renderWithAuth(<KnowledgeSearchPanel />);
    ask("  How many days of annual leave?  ");

    const item = await screen.findByRole("listitem");
    expect(within(item).getByText("Employee handbook")).toBeInTheDocument();
    expect(within(item).getByText("Employee handbook · Page 3 · Annual leave")).toBeInTheDocument();
    expect(within(item).getByText("Match 0.60")).toBeInTheDocument();
    expect(within(item).getByText(/15 working days of paid annual leave/)).toBeInTheDocument();
    expect(screen.getByText("1 matching passage, best first.")).toBeInTheDocument();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/knowledge\/search$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ query: "How many days of annual leave?" });
  });

  it("explains what happens when nothing is relevant enough", async () => {
    stubFetch(jsonResponse({ results: [], threshold: 0.35 }));
    renderWithAuth(<KnowledgeSearchPanel />);
    ask("What is the wifi password?");
    expect(await screen.findByText("Nothing relevant enough")).toBeInTheDocument();
    expect(screen.getByText(/would say it doesn’t know and suggest contacting HR/)).toBeInTheDocument();
  });

  it("asks for a question instead of sending an empty one", () => {
    const fetchMock = stubFetch();
    renderWithAuth(<KnowledgeSearchPanel />);
    ask(" ");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Type a question to search for.");
    expect(screen.getByLabelText("Question")).toHaveAttribute("aria-invalid", "true");
  });

  it.each([
    [503, ErrorCode.SERVICE_UNAVAILABLE, "Search is temporarily unavailable"],
    [429, ErrorCode.RATE_LIMITED, "a lot of test searches this hour"],
    [500, ErrorCode.INTERNAL_ERROR, "quote reference req-1"],
  ])("shows a plain message for %s %s", async (status, code, text) => {
    stubFetch(jsonResponse({ error: { code, message: "x", requestId: "req-1" } }, status));
    renderWithAuth(<KnowledgeSearchPanel />);
    ask("annual leave");
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });
});
