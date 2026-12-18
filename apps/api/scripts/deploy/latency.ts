/**
 * M10 latency baseline (plan §3, "not a gate"): times read-only calls to a deployed environment, with no sign-in
 * and nothing written. Each endpoint is called a few times to warm up, then `samples` times one after another;
 * p50/p95/max are reported. This is a baseline to compare the pilot against, not a load test.
 */

export interface LatencyEndpoint {
  name: string;
  url: string;
  /** The status a healthy deployment answers with (401 for a signed-in route called without a token). */
  expectStatus: number;
}

export interface LatencyResult {
  name: string;
  samples: number;
  p50: number;
  p95: number;
  max: number;
  /** Calls that failed or answered with another status (they are not in the timings). */
  failures: number;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Clock = () => number;

/** Nearest-rank percentile of sorted milliseconds (p in 0..100). */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function latencyEndpoints(apiUrl: string, webUrl: string): LatencyEndpoint[] {
  const api = `${new URL(apiUrl).origin}/api/v1`;
  const web = new URL(webUrl).origin;
  return [
    { name: "API alive, no database (/health/live)", url: `${api}/health/live`, expectStatus: 200 },
    { name: "API + database round trip (/health/ready)", url: `${api}/health/ready`, expectStatus: 200 },
    { name: "Signed-in route refused without a token (/me)", url: `${api}/me`, expectStatus: 401 },
    { name: "Web app page (static, CDN)", url: `${web}/`, expectStatus: 200 },
  ];
}

export async function measure(
  endpoint: LatencyEndpoint,
  options: { samples: number; warmup: number },
  fetchImpl: Fetch = fetch,
  now: Clock = () => performance.now(),
): Promise<LatencyResult> {
  const times: number[] = [];
  let failures = 0;
  for (let i = 0; i < options.warmup + options.samples; i++) {
    const start = now();
    let ok: boolean;
    try {
      const res = await fetchImpl(endpoint.url, { signal: AbortSignal.timeout(30_000) });
      await res.arrayBuffer();
      ok = res.status === endpoint.expectStatus;
    } catch {
      ok = false;
    }
    const elapsed = now() - start;
    if (i < options.warmup) continue;
    if (ok) times.push(elapsed);
    else failures++;
  }
  times.sort((a, b) => a - b);
  const round = (n: number) => Math.round(n);
  return {
    name: endpoint.name,
    samples: times.length,
    p50: round(percentile(times, 50)),
    p95: round(percentile(times, 95)),
    max: round(times.at(-1) ?? Number.NaN),
    failures,
  };
}
