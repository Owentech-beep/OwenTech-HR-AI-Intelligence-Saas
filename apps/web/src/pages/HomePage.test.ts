import { greeting } from "./HomePage";

describe("greeting (South African time)", () => {
  it.each([
    ["2026-12-13T04:30:00Z", "Good morning"], // 06:30 SAST
    ["2026-12-13T10:00:00Z", "Good afternoon"], // 12:00 SAST
    ["2026-12-13T14:59:00Z", "Good afternoon"], // 16:59 SAST
    ["2026-12-13T15:00:00Z", "Good evening"], // 17:00 SAST
    ["2026-12-13T22:30:00Z", "Good morning"], // 00:30 SAST next day
  ])("%s → %s", (iso, expected) => {
    expect(greeting(new Date(iso))).toBe(expected);
  });
});
