/**
 * "2999.00" → "R2,999"; "2999.50" → "R2,999.50". Works on the decimal string from the API so no floating
 * point is involved. Matches how the PRD and proposals write rand amounts.
 */
export function formatRand(decimal: string): string {
  const [whole = "0", cents = ""] = decimal.split(".");
  const grouped = whole.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return cents && !/^0+$/.test(cents) ? `R${grouped}.${cents.padEnd(2, "0")}` : `R${grouped}`;
}

/** Optional public link for sales enquiries (VITE_SALES_CONTACT_URL), e.g. a mailto: or booking page. */
export function salesContactUrl(): string | null {
  const url = import.meta.env.VITE_SALES_CONTACT_URL?.trim();
  return url && /^(https:\/\/|mailto:)/i.test(url) ? url : null;
}
