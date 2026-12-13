import { formatRand } from "./money";

describe("formatRand", () => {
  it.each([
    ["2999.00", "R2,999"],
    ["15000.00", "R15,000"],
    ["7500", "R7,500"],
    ["2999.50", "R2,999.50"],
    ["0.00", "R0"],
    ["1234567.05", "R1,234,567.05"],
  ])("%s → %s", (input, expected) => {
    expect(formatRand(input)).toBe(expected);
  });
});
