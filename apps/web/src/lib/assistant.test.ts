import { ErrorCode, type ErrorCode as ErrorCodeT } from "@owentech/shared";
import { ApiError } from "./api";
import { citationNumber, parseAnswer, segmentsOf, sendErrorCopy } from "./assistant";

describe("segmentsOf", () => {
  it("splits text and citation markers", () => {
    expect(segmentsOf("Leave is 15 days [S1].")).toEqual([
      { kind: "text", text: "Leave is 15 days " },
      { kind: "cite", label: "S1" },
      { kind: "text", text: "." },
    ]);
  });

  it("expands grouped markers", () => {
    expect(segmentsOf("[S1, S3]")).toEqual([
      { kind: "cite", label: "S1" },
      { kind: "cite", label: "S3" },
    ]);
  });

  it("keeps anything that isn't a marker as literal text", () => {
    expect(segmentsOf("[see note] [S] [s1] <b>x</b>")).toEqual([
      { kind: "text", text: "[see note] [S] [s1] <b>x</b>" },
    ]);
  });
});

describe("parseAnswer", () => {
  it("builds paragraphs and bullet lists", () => {
    const blocks = parseAnswer(
      "You get 15 days [S1].\n\n- Full-time staff\n- Part-time: pro rata [S2]\nAsk HR.",
    );
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "list", "paragraph"]);
    expect(blocks[1]).toMatchObject({
      kind: "list",
      items: [[{ text: "Full-time staff" }], expect.any(Array)],
    });
  });

  it("joins wrapped lines into one paragraph and handles CRLF", () => {
    expect(parseAnswer("one\r\ntwo")).toEqual([
      { kind: "paragraph", segments: [{ kind: "text", text: "one two" }] },
    ]);
  });

  it("returns HTML untouched as text segments (never markup)", () => {
    const blocks = parseAnswer('<script>alert(1)</script>\n<img src=x onerror="alert(1)">');
    const texts = blocks.flatMap((b) => (b.kind === "paragraph" ? b.segments : b.items.flat()));
    expect(texts.every((s) => s.kind === "text")).toBe(true);
    expect(texts.map((s) => (s.kind === "text" ? s.text : "")).join(" ")).toContain("<script>");
  });
});

describe("citationNumber", () => {
  it("shows only the number", () => expect(citationNumber("S12")).toBe("12"));
});

describe("sendErrorCopy", () => {
  const err = (status: number, code: ErrorCodeT) => new ApiError(status, code, "", null);

  it("offers a retry when the assistant is busy or rate-limited", () => {
    expect(sendErrorCopy(err(503, ErrorCode.SERVICE_UNAVAILABLE)).retry).toBe(true);
    expect(sendErrorCopy(err(429, ErrorCode.RATE_LIMITED)).retry).toBe(true);
  });

  it("doesn't offer a retry for validation or suspended companies", () => {
    expect(sendErrorCopy(err(400, ErrorCode.VALIDATION_FAILED)).retry).toBe(false);
    expect(sendErrorCopy(err(403, ErrorCode.COMPANY_SUSPENDED)).retry).toBe(false);
  });

  it("treats network failures as retryable", () => {
    expect(sendErrorCopy(new TypeError("Failed to fetch"))).toEqual({
      message: expect.stringContaining("connection"),
      retry: true,
    });
  });
});
