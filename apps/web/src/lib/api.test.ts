import { vi } from "vitest";
import { COMPANY_SELECTION_HEADER } from "@owentech/shared";
import { ApiError, fetchMe } from "./api";
import { setSelectedCompanyId } from "./companySelection";
import { IDS, jsonResponse, meResponse, membership } from "../test/renderWithAuth";

function headersOf(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return init.headers as Record<string, string>;
}

describe("fetchMe", () => {
  beforeEach(() => window.localStorage.clear());

  it("sends the bearer token and returns the validated body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(meResponse([membership("A")])));
    vi.stubGlobal("fetch", fetchMock);

    const me = await fetchMe({ accessToken: "tok-123" });

    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/v1\/me$/);
    expect(headersOf(fetchMock).Authorization).toBe("Bearer tok-123");
    expect(headersOf(fetchMock)[COMPANY_SELECTION_HEADER]).toBeUndefined();
    expect(me.memberships[0]?.company.name).toBe("Acacia Logistics");
  });

  it("sends the stored company selection header", async () => {
    setSelectedCompanyId(IDS.companyB);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(meResponse([])));
    vi.stubGlobal("fetch", fetchMock);

    await fetchMe({ accessToken: "tok" });

    expect(headersOf(fetchMock)[COMPANY_SELECTION_HEADER]).toBe(IDS.companyB);
  });

  it("omits the selection header when explicitly passed null", async () => {
    setSelectedCompanyId(IDS.companyB);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(meResponse([])));
    vi.stubGlobal("fetch", fetchMock);

    await fetchMe({ accessToken: "tok", companyId: null });

    expect(headersOf(fetchMock)[COMPANY_SELECTION_HEADER]).toBeUndefined();
  });

  it("turns the error envelope into an ApiError with code and request id", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: { code: "UNAUTHENTICATED", message: "Sign in", requestId: "req-1" } }, 401),
        ),
    );

    const err = await fetchMe({ accessToken: "tok" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: "UNAUTHENTICATED", requestId: "req-1" });
  });

  it("handles an error body that is not an envelope", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Bad gateway", { status: 502 })));

    const err = await fetchMe({ accessToken: "tok" }).catch((e: unknown) => e);

    expect(err).toMatchObject({ status: 502, code: null, requestId: null });
  });

  it("rejects a success body that breaks the shared contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ user: { id: "not-a-uuid" } })));

    await expect(fetchMe({ accessToken: "tok" })).rejects.toBeInstanceOf(ApiError);
  });
});
