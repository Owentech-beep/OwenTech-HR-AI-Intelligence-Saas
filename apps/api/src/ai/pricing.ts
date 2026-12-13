/**
 * Cost of a provider call from the versioned price list (migration 0014 `ai_model_prices`, M5 plan §4.3).
 *
 * Decimal maths only: prices arrive from Postgres as numeric strings and are converted to integers (millionths
 * of a dollar per million tokens; ten-thousandths of a rand per dollar), so nothing goes through binary
 * floating point. Results are numeric(14,6) strings, rounded half up.
 */
export interface ModelPrice {
  id: string;
  provider: "anthropic" | "voyage";
  modelId: string;
  /** Decimal strings, USD per million tokens. */
  inputUsdPerMtok: string;
  outputUsdPerMtok: string;
  cacheReadUsdPerMtok: string;
  cacheWriteUsdPerMtok: string;
  /** Decimal string, ZAR per USD. */
  usdZarRate: string;
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface Cost {
  usd: string;
  zar: string;
}

/** "2.5" with scale 6 → 2500000n. Rejects anything that isn't a plain non-negative decimal. */
export function toScaled(value: string, scale: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new Error("invalid decimal");
  const frac = (m[2] ?? "").padEnd(scale, "0");
  if (frac.length > scale && /[1-9]/.test(frac.slice(scale))) throw new Error("too many decimal places");
  return BigInt(m[1]!) * 10n ** BigInt(scale) + BigInt(frac.slice(0, scale) || "0");
}

/** Integer division rounded half up (non-negative operands). */
function divRound(n: bigint, d: bigint): bigint {
  return (n + d / 2n) / d;
}

export function formatScaled(v: bigint, scale: number): string {
  const s = v.toString().padStart(scale + 1, "0");
  return `${s.slice(0, -scale)}.${s.slice(-scale)}`;
}

function tokens(n: number | undefined): bigint {
  const v = n ?? 0;
  if (!Number.isInteger(v) || v < 0) throw new Error("invalid token count");
  return BigInt(v);
}

/** Micro-dollars (1e-6 USD) for these tokens at this price. */
export function costMicroUsd(price: ModelPrice, t: TokenCounts): bigint {
  // price × 1e6 (scaled) × tokens / 1e6 tokens-per-mtok = micro-dollars × 1e6 → divide by 1e6 once at the end.
  const sum =
    tokens(t.inputTokens) * toScaled(price.inputUsdPerMtok, 6) +
    tokens(t.outputTokens) * toScaled(price.outputUsdPerMtok, 6) +
    tokens(t.cacheReadTokens) * toScaled(price.cacheReadUsdPerMtok, 6) +
    tokens(t.cacheWriteTokens) * toScaled(price.cacheWriteUsdPerMtok, 6);
  return divRound(sum, 1_000_000n);
}

/** Converts micro-dollars to a cost in USD and ZAR (both numeric(14,6) strings). */
export function toCost(microUsd: bigint, usdZarRate: string): Cost {
  const microZar = divRound(microUsd * toScaled(usdZarRate, 4), 10_000n);
  return { usd: formatScaled(microUsd, 6), zar: formatScaled(microZar, 6) };
}

export function costOf(price: ModelPrice, t: TokenCounts): Cost {
  return toCost(costMicroUsd(price, t), price.usdZarRate);
}
