import { describe, expect, it } from "vitest";
import { loadEnv } from "./env";

describe("loadEnv", () => {
  it("applies safe defaults", () => {
    const env = loadEnv({});
    expect(env).toMatchObject({ NODE_ENV: "development", PORT: 3000, APP_URL: "http://localhost:5173" });
  });

  it("coerces PORT from a string", () => {
    expect(loadEnv({ PORT: "8080" }).PORT).toBe(8080);
  });

  it("reports invalid variable names without echoing their values", () => {
    expect(() => loadEnv({ APP_URL: "not-a-url-secret-value" })).toThrow(/APP_URL/);
    try {
      loadEnv({ APP_URL: "not-a-url-secret-value" });
    } catch (e) {
      expect((e as Error).message).not.toContain("secret-value");
    }
  });
});
