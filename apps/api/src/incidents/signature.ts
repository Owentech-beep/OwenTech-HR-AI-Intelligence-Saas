import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * M8 webhook signing (threat model T12): HMAC-SHA256 over `<unix seconds>.<raw body>`, sent as
 * `X-OwenTech-Signature: sha256=<hex>` with `X-OwenTech-Timestamp`. The receiver recomputes it over the exact
 * bytes it received and rejects timestamps outside a 5-minute window, so an old alert can't be replayed.
 */
export const SIGNATURE_HEADER = "X-OwenTech-Signature";
export const TIMESTAMP_HEADER = "X-OwenTech-Timestamp";
export const DELIVERY_HEADER = "X-OwenTech-Delivery";
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function signBody(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex")}`;
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "missing_headers" | "bad_timestamp" | "stale_timestamp" | "bad_signature" };

export function verifySignature(
  secret: string,
  headers: { signature?: string | null; timestamp?: string | null },
  rawBody: string,
  nowSeconds: number,
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): SignatureCheck {
  const { signature, timestamp } = headers;
  if (!signature || !timestamp) return { ok: false, reason: "missing_headers" };
  if (!/^\d{9,11}$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };
  const ts = Number(timestamp);
  // Both directions: an old (replayed) alert and one dated in the future are refused.
  if (Math.abs(nowSeconds - ts) > toleranceSeconds) return { ok: false, reason: "stale_timestamp" };
  const expected = Buffer.from(signBody(secret, ts, rawBody), "utf8");
  const given = Buffer.from(signature, "utf8");
  // Constant-time compare (lengths first: timingSafeEqual needs equal lengths).
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}
