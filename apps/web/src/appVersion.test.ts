import { appVersionPlugin, appVersionTag } from "./appVersion";

describe("app version tag (M10)", () => {
  it("adds the deployed commit, shortened, as a meta tag", () => {
    expect(appVersionTag("9F3A2C1B0E4D5A6B7C8D9E0F1A2B3C4D5E6F7A8B")).toBe(
      '<meta name="app-version" content="9f3a2c1" />',
    );
  });

  it("adds nothing for a missing or odd value, instead of echoing it into the page", () => {
    for (const odd of [undefined, "", "main", '"><script>', "abc12"]) expect(appVersionTag(odd)).toBeNull();
  });

  it("puts the tag in the page head", () => {
    const transform = appVersionPlugin("9f3a2c1b").transformIndexHtml as (html: string) => string;
    expect(transform("<html><head><title>x</title></head><body></body></html>")).toContain(
      '<meta name="app-version" content="9f3a2c1" />\n  </head>',
    );
    const untouched = appVersionPlugin(undefined).transformIndexHtml as (html: string) => string;
    expect(untouched("<head></head>")).toBe("<head></head>");
  });
});
