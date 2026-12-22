import { Decimal, exchangeRate, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { checkReceipt, datesOfWindow, matches, type ReceiptFacts } from "./index.ts";

const receipt = (amount: string, extra: Partial<ReceiptFacts> = {}): ReceiptFacts => ({
  total: Money.of(amount, "EUR"),
  purchasedOn: "2026-03-10",
  restaurant: false,
  ...extra,
});
const txn = (amount: string, date = "2026-03-10", currency = "EUR") => ({
  amount: Money.of(amount, currency),
  date,
});

describe("matching a receipt with a transaction", () => {
  it("BUD-15@import FR 3: the exact amount of an expense matches; one minor unit more or less, or an income, does not", () => {
    expect(matches(receipt("146.32"), txn("-146.32"), null)).toBe(true);
    expect(matches(receipt("146.32"), txn("-146.33"), null)).toBe(false);
    expect(matches(receipt("146.32"), txn("-146.31"), null)).toBe(false);
    expect(matches(receipt("146.32"), txn("146.32"), null)).toBe(false);
  });

  it("BUD-15@import FR 3: the date is within ±3 days, both ends included", () => {
    expect(matches(receipt("10"), txn("-10", "2026-03-07"), null)).toBe(true);
    expect(matches(receipt("10"), txn("-10", "2026-03-13"), null)).toBe(true);
    expect(matches(receipt("10"), txn("-10", "2026-03-06"), null)).toBe(false);
    expect(matches(receipt("10"), txn("-10", "2026-03-14"), null)).toBe(false);
    expect(datesOfWindow("2026-03-01")).toEqual({ from: "2026-02-26", to: "2026-03-04" });
  });

  it("BUD-15@import AC4: a restaurant's transaction may exceed the receipt by a tip of at most 25 %", () => {
    const restaurant = receipt("40.00", { restaurant: true });
    expect(matches(restaurant, txn("-46.00"), null)).toBe(true);
    expect(matches(restaurant, txn("-50.00"), null)).toBe(true);
    expect(matches(restaurant, txn("-50.01"), null)).toBe(false);
    expect(matches(restaurant, txn("-39.99"), null)).toBe(false);
    expect(matches(receipt("40.00"), txn("-46.00"), null)).toBe(false);
  });

  it("FLW-42@import AC3: a restaurant receipt of 40,00 matches a transaction of 46,00", () => {
    expect(matches(receipt("40.00", { restaurant: true }), txn("-46.00"), null)).toBe(true);
  });

  const rate = exchangeRate({ base: "USD", quote: "EUR", rate: "0.9", date: "2026-03-10", source: "ECB" });
  const dollars = receipt("100.00", { total: Money.of("100.00", "USD") });

  it("BUD-15@import EC1: another currency matches at the rate of the transaction's date within 3 %", () => {
    // 100 USD = 90 EUR; the tolerance is 2,70 EUR.
    expect(matches(dollars, txn("-92.70"), rate)).toBe(true);
    expect(matches(dollars, txn("-92.71"), rate)).toBe(false);
    expect(matches(dollars, txn("-87.30"), rate)).toBe(true);
    expect(matches(dollars, txn("-87.29"), rate)).toBe(false);
  });

  it("BUD-15@import FR 12: without a rate, or with a rate of another pair, another currency never matches", () => {
    expect(matches(dollars, txn("-90.00"), null)).toBe(false);
    const other = exchangeRate({ ...rate, base: "GBP", rate: new Decimal("0.9") });
    expect(matches(dollars, txn("-90.00"), other)).toBe(false);
  });

  it("BUD-15@import FR 12: the tip of a restaurant is not added to the 3 % of another currency", () => {
    expect(matches({ ...dollars, restaurant: true }, txn("-100.00"), rate)).toBe(false);
  });
});

describe("the fields entered by hand", () => {
  const input = { amount: "146.32", currency: "EUR", date: "2026-03-10", merchant: " Carrefour " };

  it("BUD-15@import FR 3: amount, date, currency and merchant are checked and trimmed", () => {
    const checked = checkReceipt(input, "2026-03-10");
    expect(checked.kind === "ok" && checked.receipt.merchant).toBe("Carrefour");
    expect(checked.kind === "ok" && checked.receipt.restaurant).toBe(false);
  });

  it.each([
    [{ amount: "0" }, "amount"],
    [{ amount: "-1" }, "amount"],
    [{ amount: "1.001" }, "amount"],
    [{ amount: "1e3" }, "amount"],
    [{ currency: "XXQ" }, "currency"],
    [{ date: "2026-02-30" }, "date"],
    [{ date: "2026-03-12" }, "date"],
    [{ merchant: "  " }, "merchant"],
    [{ merchant: "a".repeat(201) }, "merchant"],
  ])("BUD-15@import FR 3: %o is refused", (change, field) => {
    expect(checkReceipt({ ...input, ...change }, "2026-03-10")).toMatchObject({ kind: "invalid", field });
  });
});
