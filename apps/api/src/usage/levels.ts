import type { UsageLevel } from "@owentech/shared";
import { formatScaled, toScaled } from "../ai/pricing";

/**
 * Usage maths for M7 (plan §5). Units and money arrive from Postgres as numeric strings; everything here is
 * integer (bigint) arithmetic on scaled values, so no binary floating point decides a quota.
 */

const UNIT_SCALE = 4;

/** Normalises a numeric string from Postgres to at most 4 decimal places ("12.3" → "12.3000"). */
export function unitsString(value: string): string {
  return formatScaled(roundTo(value, UNIT_SCALE), UNIT_SCALE);
}

/** A non-negative decimal string rounded half up to `scale` places, as a scaled bigint. */
function roundTo(value: string, scale: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new Error("invalid decimal");
  const frac = m[2] ?? "";
  if (frac.length <= scale) return toScaled(value, scale);
  const kept = toScaled(`${m[1]}.${frac.slice(0, scale)}`, scale);
  return frac.charCodeAt(scale) >= 53 /* "5" */ ? kept + 1n : kept;
}

/** A decimal string rounded half up to 2 places ("12.345678" → "12.35"). */
export function moneyString(value: string): string {
  return formatScaled(roundTo(value, 2), 2);
}

/**
 * ok below 80%, warning from 80%, exhausted from 100% of `total` (allowance + paid blocks). A total of 0
 * (no plan, or a zero allowance) is exhausted: never silently unlimited.
 */
export function usageLevel(used: string, total: number): UsageLevel {
  if (!Number.isInteger(total) || total <= 0) return "exhausted";
  const u = toScaled(unitsString(used), UNIT_SCALE);
  const t = BigInt(total) * 10n ** BigInt(UNIT_SCALE);
  if (u >= t) return "exhausted";
  if (u * 100n >= t * 80n) return "warning";
  return "ok";
}

/** `part` as a percentage of `whole`, one decimal place, rounded half up. `whole` of 0 → 100 (or 0 if unused). */
export function percentOf(part: string, whole: string): number {
  const p = roundTo(part, 6);
  const w = roundTo(whole, 6);
  if (w === 0n) return p === 0n ? 0 : 100;
  const perMille = (p * 1000n + w / 2n) / w;
  return Number(perMille) / 10;
}
