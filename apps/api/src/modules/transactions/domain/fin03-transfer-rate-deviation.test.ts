import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { transferRateDeviation } from "./transfers.ts";

/** FIN-03@PoC FR 36, AC30: the deviation of the entered rate from the official one, without I/O; synthetic numbers. */
const d = (v: string) => new Decimal(v);

describe("FIN-03@PoC FR 36: deviation of the entered rate from the official rate", () => {
  it("FIN-03@PoC FR 36 (the AC30 numbers, server part): 100,00 EUR → 4 600,00 UAH at 43,50 is 5,75 % — above the threshold", () => {
    expect(transferRateDeviation(d("43.5"), d("100.00"), d("4600.00"))).toEqual({
      percent: "5.75",
      exceeds: true,
    });
  });

  it("FIN-03@PoC FR 36: exactly 5 % is no warning; the deviation is absolute (a lower rate counts too)", () => {
    expect(transferRateDeviation(d("40"), d("100"), d("4200"))).toEqual({ percent: "5.00", exceeds: false });
    expect(transferRateDeviation(d("40"), d("100"), d("3800"))).toEqual({ percent: "5.00", exceeds: false });
    expect(transferRateDeviation(d("40"), d("100"), d("3799"))).toEqual({ percent: "5.02", exceeds: true });
  });

  it("FIN-03@PoC FR 36: the same rate is 0 %; a non-positive input has no deviation", () => {
    expect(transferRateDeviation(d("43.5"), d("100"), d("4350"))).toEqual({
      percent: "0.00",
      exceeds: false,
    });
    expect(transferRateDeviation(d("0"), d("100"), d("4350"))).toBeNull();
    expect(transferRateDeviation(d("43.5"), d("0"), d("4350"))).toBeNull();
  });
});
