import { describe, expect, it } from "vitest";
import { pageTransitionKey } from "./AppShell";

describe("pageTransitionKey", () => {
  it("keeps the assistant mounted when the first question opens its conversation", () => {
    expect(pageTransitionKey("/assistant")).toBe(
      pageTransitionKey("/assistant/0b5e3c1a-2d4f-4e6a-9c8b-1a2b3c4d5e6f"),
    );
  });

  it("still treats other pages as new pages", () => {
    expect(pageTransitionKey("/requests")).not.toBe(pageTransitionKey("/requests/new"));
    expect(pageTransitionKey("/documents")).not.toBe(pageTransitionKey("/assistant"));
    expect(pageTransitionKey("/assistants")).toBe("/assistants");
  });
});
