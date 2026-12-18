import { describe, expect, it } from "vitest";
import { latencyEndpoints, measure, percentile } from "../scripts/deploy/latency";

describe("latency baseline", () => {
  it("takes nearest-rank percentiles", () => {
    const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNaN();
  });

  it("only measures read-only URLs on the given origins", () => {
    const endpoints = latencyEndpoints("https://api.example/anything", "https://web.example/x");
    expect(endpoints.map((e) => e.url)).toEqual([
      "https://api.example/api/v1/health/live",
      "https://api.example/api/v1/health/ready",
      "https://api.example/api/v1/me",
      "https://web.example/",
    ]);
  });

  it("skips warm-up calls and counts wrong statuses and errors as failures", async () => {
    let call = 0;
    let clock = 0;
    const statuses = [200, 200, 200, 500];
    const fetchImpl = async () => {
      const i = call++;
      clock += 10 * (i + 1);
      if (i === 4) throw new Error("network down");
      return new Response("ok", { status: statuses[i] ?? 200 });
    };
    const result = await measure(
      { name: "x", url: "https://api.example/", expectStatus: 200 },
      { samples: 4, warmup: 2 },
      fetchImpl,
      () => clock,
    );
    // Calls 0-1 are warm-up; call 3 answers 500 and call 4 throws: both failures; call 2 and 5 are timed.
    expect(result).toMatchObject({ samples: 2, failures: 2 });
    expect(result.p50).toBe(30);
    expect(result.max).toBe(60);
  });
});
