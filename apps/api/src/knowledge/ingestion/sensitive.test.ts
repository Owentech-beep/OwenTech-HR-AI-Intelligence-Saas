import { describe, expect, it } from "vitest";
import { countSaIdNumbers, isValidSaIdNumber, luhnValid } from "./sensitive";
import { makeSaIdNumber } from "../../../test/support/document-fixtures";

describe("SA ID number guard", () => {
  const valid = makeSaIdNumber(); // synthetic, Luhn-valid

  it("Luhn check", () => {
    expect(luhnValid("79927398713")).toBe(true);
    expect(luhnValid("79927398710")).toBe(false);
  });

  it("accepts a valid synthetic ID and rejects bad checksums, dates and citizenship digits", () => {
    expect(isValidSaIdNumber(valid)).toBe(true);
    const badCheck = valid.slice(0, 12) + String((Number(valid[12]) + 1) % 10);
    expect(isValidSaIdNumber(badCheck)).toBe(false);
    expect(isValidSaIdNumber(makeSaIdNumber("901315"))).toBe(false); // month 13
    expect(isValidSaIdNumber(makeSaIdNumber("900231"))).toBe(false); // 31 February
    expect(isValidSaIdNumber(makeSaIdNumber("900215", "4800", "7"))).toBe(false);
  });

  it("finds IDs in running text, with or without group separators", () => {
    expect(countSaIdNumbers(`Employee ID ${valid} was captured.`)).toBe(1);
    const spaced = `${valid.slice(0, 6)} ${valid.slice(6, 10)} ${valid.slice(10)}`;
    expect(countSaIdNumbers(`ID: ${spaced}.`)).toBe(1);
  });

  it("ignores numbers that are not IDs", () => {
    expect(countSaIdNumbers("Call 0821234567 or see policy 2026/01.")).toBe(0);
    expect(countSaIdNumbers(`Reference ${valid}9 is longer than an ID.`)).toBe(0);
    expect(countSaIdNumbers("Employees receive 21 days of leave per year.")).toBe(0);
  });
});
