import { describe, expect, it } from "vitest";
import { ErrorCode, errorEnvelopeSchema } from "./errors";

describe("errorEnvelopeSchema", () => {
  it("accepts a well-formed envelope", () => {
    const parsed = errorEnvelopeSchema.parse({
      error: { code: ErrorCode.RESOURCE_NOT_FOUND, message: "Not found.", requestId: "abc" },
    });
    expect(parsed.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("rejects unknown error codes", () => {
    expect(() =>
      errorEnvelopeSchema.parse({ error: { code: "MADE_UP", message: "x", requestId: "abc" } }),
    ).toThrow();
  });

  it("rejects a missing requestId", () => {
    expect(() => errorEnvelopeSchema.parse({ error: { code: "BAD_REQUEST", message: "x" } })).toThrow();
  });
});
