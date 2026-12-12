import { acceptInvitationPath, authConfirmUrl, safeNextPath } from "./safeRedirect";

describe("safeNextPath", () => {
  it.each([
    ["/me", "/me"],
    ["/accept-invitation?invitationId=abc", "/accept-invitation?invitationId=abc"],
    ["/a/b?x=1#top", "/a/b?x=1#top"],
  ])("keeps the same-site path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    "https://evil.example/",
    "//evil.example/path",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "evil.example",
    "/\t/evil.example",
    "",
    null,
    undefined,
    42,
    `/${"a".repeat(600)}`,
  ])("rejects %s", (input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it("uses the given fallback", () => {
    expect(safeNextPath("//x", "/me")).toBe("/me");
  });
});

describe("authConfirmUrl / acceptInvitationPath", () => {
  it("builds the confirm URL with an encoded, safe next path", () => {
    const url = new URL(authConfirmUrl("http://localhost:5173", acceptInvitationPath("id-1")));
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("next")).toBe("/accept-invitation?invitationId=id-1");
  });

  it("never embeds an unsafe next path", () => {
    expect(new URL(authConfirmUrl("http://localhost:5173", "//evil.example")).searchParams.get("next")).toBe(
      "/",
    );
  });
});
