import { describe, expect, it } from "vitest";
import { invitationRedirectUrl } from "./invite-mailer";

describe("invitationRedirectUrl", () => {
  it("sends the invitee through /auth/confirm to the accept page", () => {
    const url = new URL(
      invitationRedirectUrl("https://app.example.co.za/", "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11"),
    );
    expect(url.origin).toBe("https://app.example.co.za");
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("next")).toBe(
      "/accept-invitation?invitationId=6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11",
    );
  });

  it("always has a query string, so the email template can append &token_hash=…", () => {
    expect(invitationRedirectUrl("http://localhost:5173", "x")).toMatch(/\/auth\/confirm\?next=/);
  });
});
