import { describe, expect, it } from "vitest";
import { repeatsHeader } from "./format.ts";

describe("IMP-01@PoC FR 5: an operation is never taken for a repeated header", () => {
  it("IMP-01@PoC FR 5: a row equal to the chosen header row but with a date or an amount is an operation", () => {
    const operation = ["2026-10-03", "Coffee", "-4,50"];
    expect(repeatsHeader([...operation], operation)).toBe(false);
    expect(repeatsHeader(["", "Coffee", "-4,50"], ["", "Coffee", "-4,50"])).toBe(false);
    expect(repeatsHeader(["Date", "Text", "Amount"], ["Date", "Text", "Amount"])).toBe(true);
  });
});
