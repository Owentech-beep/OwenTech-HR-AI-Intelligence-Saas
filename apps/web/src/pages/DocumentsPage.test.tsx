import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { ErrorCode } from "@owentech/shared";
import { DOCUMENTS_POLL_MS, DocumentsPage } from "./DocumentsPage";
import { uploadToSignedTarget } from "../lib/storageUpload";
import { jsonResponse, renderWithAuth } from "../test/renderWithAuth";
import { SIGNED_UPLOAD, doc, testFile } from "../test/documents";

vi.mock("../lib/storageUpload", () => ({ uploadToSignedTarget: vi.fn() }));
const upload = vi.mocked(uploadToSignedTarget);

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const list = (...documents: ReturnType<typeof doc>[]) => jsonResponse({ documents });
const apiError = (status: number, code: string, message = "x") =>
  jsonResponse({ error: { code, message, requestId: "req-1" } }, status);

describe("DocumentsPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    upload.mockReset();
  });

  it("shows a loading state first", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderWithAuth(<DocumentsPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading documents…");
  });

  it("offers the test search only once a document is in use", async () => {
    stubFetch(list(doc({ title: "Code of conduct", status: "processing", chunkCount: 0 })));
    const { unmount } = renderWithAuth(<DocumentsPage />);
    expect(await screen.findByRole("listitem")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Test search" })).not.toBeInTheDocument();
    unmount();

    stubFetch(list(doc({ title: "Employee handbook", status: "active", chunkCount: 3 })));
    renderWithAuth(<DocumentsPage />);
    expect(await screen.findByRole("heading", { name: "Test search" })).toBeInTheDocument();
  });

  it("shows the empty state with a way to upload", async () => {
    stubFetch(list());
    renderWithAuth(<DocumentsPage />);
    expect(await screen.findByText("No documents in use yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upload your first document" }));
    expect(screen.getByRole("heading", { name: "Upload a document" })).toBeInTheDocument();
  });

  it("lists documents with status, failure reason and summary counts", async () => {
    stubFetch(
      list(
        doc({ title: "Employee handbook", status: "active", chunkCount: 42 }),
        doc({
          title: "Leave policy",
          status: "failed",
          failureReason: "No text could be extracted. Scanned documents aren't supported yet.",
        }),
        doc({ title: "Code of conduct", status: "processing", chunkCount: 0 }),
      ),
    );
    renderWithAuth(<DocumentsPage />);

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const failed = screen.getByRole("listitem", { name: "Leave policy" });
    expect(within(failed).getByText("Needs attention")).toBeInTheDocument();
    expect(within(failed).getByText(/Scanned documents aren't supported yet/)).toBeInTheDocument();
    expect(
      within(screen.getByRole("listitem", { name: "Employee handbook" })).getByText("In use"),
    ).toBeInTheDocument();
    expect(screen.getByText("42 sections ready for the HR assistant.")).toBeInTheDocument();

    const stat = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;
    expect(stat("In use")).toHaveTextContent("1");
    expect(stat("Needs attention")).toHaveTextContent("1");
    expect(stat("Processing")).toHaveTextContent("1");
    // Replace waits until processing has finished.
    const processing = screen.getByRole("listitem", { name: "Code of conduct" });
    expect(within(processing).getByRole("button", { name: /Replace file/ })).toBeDisabled();
  });

  it("explains the page is for admins and HR managers when the API says 403", async () => {
    stubFetch(apiError(403, ErrorCode.FORBIDDEN));
    renderWithAuth(<DocumentsPage />);
    expect(
      await screen.findByText("Only company admins and HR managers can manage documents"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload document" })).not.toBeInTheDocument();
  });

  it("sends multi-company users to pick a company", async () => {
    stubFetch(apiError(400, ErrorCode.COMPANY_SELECTION_REQUIRED));
    renderWithAuth(<DocumentsPage />);
    expect(await screen.findByText("Choose a company first")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to my account" })).toHaveAttribute("href", "/me");
  });

  it("offers a retry after a server error", async () => {
    const fetchMock = stubFetch(apiError(500, ErrorCode.INTERNAL_ERROR), list(doc({ title: "Handbook" })));
    renderWithAuth(<DocumentsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Handbook")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uploads a document and shows it as processing", async () => {
    const created = doc({ title: "Leave policy 2026", status: "uploading", chunkCount: 0 });
    const fetchMock = stubFetch(
      list(),
      jsonResponse({ document: created, upload: SIGNED_UPLOAD }, 201),
      jsonResponse({ ...created, status: "queued" }, 202),
      list({ ...created, status: "queued" }),
    );
    upload.mockResolvedValue(undefined);
    renderWithAuth(<DocumentsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Upload document" }));
    const input = screen.getByLabelText(/Drop a file here/);
    fireEvent.change(input, { target: { files: [testFile("leave-policy-2026.pdf")] } });
    expect(screen.getByLabelText("Title")).toHaveValue("Leave policy 2026");
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "leave_policy" } });
    fireEvent.click(screen.getByRole("button", { name: "Upload document" }));

    expect(await screen.findByText(/is uploaded and being processed/)).toBeInTheDocument();
    expect(await screen.findByText("Queued")).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("checks the form before calling the API", async () => {
    const fetchMock = stubFetch(list());
    renderWithAuth(<DocumentsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload document" }));
    fireEvent.click(screen.getByRole("button", { name: "Upload document" }));
    expect(screen.getByText("Choose a PDF or Word (.docx) file.")).toBeInTheDocument();
    expect(screen.getByText("Enter a title of 2–200 characters.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Drop a file here/), {
      target: { files: [testFile("policy.docm")] },
    });
    expect(screen.getByText(/Macro-enabled Word files/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("archives only after confirmation", async () => {
    const handbook = doc({ title: "Handbook" });
    const fetchMock = stubFetch(list(handbook), new Response(null, { status: 204 }), list());
    renderWithAuth(<DocumentsPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Archive Handbook/ }));
    const confirm = screen.getByRole("group", { name: "Confirm archiving Handbook" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

    expect(await screen.findByText(/was archived/)).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(url).toMatch(new RegExp(`/knowledge/documents/${handbook.id}$`));
  });

  it("keeps checking while a document is processing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const processing = doc({ title: "Handbook", status: "processing", chunkCount: 0 });
      const fetchMock = stubFetch(list(processing), list({ ...processing, status: "active", chunkCount: 9 }));
      renderWithAuth(<DocumentsPage />);
      expect(await screen.findByText("Processing", { selector: "span" })).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DOCUMENTS_POLL_MS);
      });

      expect(await screen.findByText("9 sections ready for the HR assistant.")).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for archived documents only when the box is ticked", async () => {
    const fetchMock = stubFetch(list(), list(doc({ title: "Old policy", status: "archived" })));
    renderWithAuth(<DocumentsPage />);
    fireEvent.click(await screen.findByLabelText("Show archived"));
    expect(await screen.findByText("Old policy")).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toMatch(/includeArchived/);
    expect(String(fetchMock.mock.calls[1]?.[0])).toMatch(/\?includeArchived=true$/);
    expect(screen.queryByRole("button", { name: /Archive Old policy/ })).not.toBeInTheDocument();
  });
});
