/**
 * Sensitive-data guard (CLAUDE.md non-negotiable 3, M3 plan §8 item 4): documents containing valid South
 * African ID numbers are rejected before any chunk is stored.
 *
 * A South African ID number is YYMMDD SSSS C A Z: a valid birth date, a 4-digit sequence, a citizenship
 * digit (0 citizen, 1 permanent resident, 2 refugee), a digit A, and a Luhn check digit Z. Spaces or hyphens
 * between the groups (e.g. "800101 5009 087") are accepted. Only the count is returned, never the numbers.
 */

const CANDIDATE = /(?<![\d])(\d{6})[ -]?(\d{4})[ -]?(\d{3})(?![\d])/g;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function isValidSaIdNumber(id: string): boolean {
  if (!/^\d{13}$/.test(id)) return false;
  const month = Number(id.slice(2, 4));
  const day = Number(id.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]!) return false;
  if (!"012".includes(id[10]!)) return false;
  return luhnValid(id);
}

export function countSaIdNumbers(text: string): number {
  let n = 0;
  for (const m of text.matchAll(CANDIDATE)) {
    if (isValidSaIdNumber(`${m[1]}${m[2]}${m[3]}`)) n++;
  }
  return n;
}
