import { describe, expect, it } from "vitest";
import {
  HR_TRANSITIONS,
  REQUEST_STATUSES,
  canHrMoveTo,
  canReopen,
  createHrRequestCommentSchema,
  createHrRequestSchema,
  listHrRequestsQuerySchema,
  updateHrRequestSchema,
} from "./requests";

describe("HR status transitions", () => {
  it("never leaves closed", () => {
    for (const to of REQUEST_STATUSES) expect(canHrMoveTo("closed", to)).toBe(false);
  });

  it("never moves back to open or to the same status", () => {
    for (const from of REQUEST_STATUSES) {
      expect(HR_TRANSITIONS[from]).not.toContain("open");
      expect(HR_TRANSITIONS[from]).not.toContain(from);
    }
  });

  it("can resolve or close anything that isn't finished", () => {
    for (const from of ["open", "triaged", "in_progress", "waiting_for_employee"] as const) {
      expect(canHrMoveTo(from, "resolved")).toBe(true);
      expect(canHrMoveTo(from, "closed")).toBe(true);
    }
  });
});

describe("canReopen", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  it("allows 14 days after resolving", () => {
    expect(canReopen("2026-12-07T10:00:01Z", now)).toBe(true);
    expect(canReopen("2026-12-06T10:00:00Z", now)).toBe(false);
    expect(canReopen(null, now)).toBe(false);
  });
});

describe("request schemas", () => {
  it("cleans and bounds the subject and description", () => {
    const r = createHrRequestSchema.parse({
      subject: "  Leave\r\n  balance\t question ",
      description: "Line one\r\nLine two\u0007",
      category: "leave",
    });
    expect(r.subject).toBe("Leave balance question");
    expect(r.description).toBe("Line one\nLine two");
    expect(() =>
      createHrRequestSchema.parse({ subject: "hi", description: "", category: "leave" }),
    ).toThrow();
    expect(() =>
      createHrRequestSchema.parse({ subject: "Valid", description: "x".repeat(4001), category: "leave" }),
    ).toThrow();
  });

  it("rejects unknown fields (no client-chosen ids, requester or status)", () => {
    expect(() =>
      createHrRequestSchema.parse({
        subject: "Valid",
        description: "",
        category: "leave",
        status: "resolved",
      }),
    ).toThrow();
    expect(() =>
      createHrRequestSchema.parse({ subject: "Valid", description: "", category: "leave", companyId: "x" }),
    ).toThrow();
  });

  it("needs something to change", () => {
    expect(() => updateHrRequestSchema.parse({})).toThrow();
    expect(updateHrRequestSchema.parse({ assignedToUserId: null })).toEqual({ assignedToUserId: null });
  });

  it("requires a non-empty comment", () => {
    expect(() => createHrRequestCommentSchema.parse({ body: "   " })).toThrow();
  });

  it("parses list filters", () => {
    expect(listHrRequestsQuerySchema.parse({ status: "open,resolved", assignee: "unassigned" })).toEqual({
      status: ["open", "resolved"],
      assignee: "unassigned",
    });
    expect(() => listHrRequestsQuerySchema.parse({ status: "nope" })).toThrow();
  });
});
