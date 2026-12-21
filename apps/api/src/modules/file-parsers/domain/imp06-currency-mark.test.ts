import { describe, expect, it } from "vitest";
import { numberCell } from "./values.ts";

describe("IMP-06@main-flows FR 1: only a currency's mark is dropped beside a number", () => {
  it.each([
    "Visa 4321",
    "ATM 1234",
    "Card 5168",
    "Acc 3",
    "12 pcs",
    "1234 Shop",
    "TRY3 x",
    "all 5",
    "top 10",
  ])("IMP-06@main-flows FR 1: «%s» is text", (cell) => {
    expect(numberCell(cell)).toBeNull();
  });

  it.each([
    "UAH 12,50",
    "12,50 uah",
    "-5 USD",
    "Eur 7",
    "100 RUR",
    "12 BGN",
    "3 USDT",
    "12,50 kr",
    "$ 3.00",
    "-5,00 грн.",
    "10 zł",
  ])("IMP-06@main-flows FR 1: «%s» is a number", (cell) => {
    expect(numberCell(cell)).not.toBeNull();
  });
});
