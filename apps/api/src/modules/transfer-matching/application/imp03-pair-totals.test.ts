import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { sumOfOperations, type CountedOperation, type ReportingTotals } from "./pair-totals.ts";

/** IMP-03@PoC FR 34: the calculation a total and the chosen pairs share. Synthetic amounts. */
const operation = (transactionId: string, amount: string): CountedOperation => ({
  transactionId,
  amount: Money.of(amount, "EUR"),
  date: "2026-10-01",
});

/** One currency: what the conversion would answer for amounts already in it. */
const inEuro: ReportingTotals = async (amounts) => ({
  currency: "EUR",
  total: amounts.reduce((sum, a) => sum.plus(a.amount), Money.zero("EUR")),
  nearestRateCount: 0,
  unavailableCount: 0,
});

describe("IMP-03@PoC FR 34: the sum of the operations taken", () => {
  it("counts an operation that several pairs name once, without its sign, in exact arithmetic", async () => {
    const sum = await sumOfOperations(inEuro, [
      operation("a", "-0.10"),
      operation("b", "0.20"),
      operation("a", "-0.10"),
    ]);
    expect(sum.amount?.toJSON()).toEqual(Money.of("0.30", "EUR").toJSON());
    expect(sum.count).toBe(2);
  });

  it("a read that stopped at its limit has no amount and no hint, never a part of the sum", async () => {
    const stopped: ReportingTotals = async (amounts) => ({
      ...(await inEuro(amounts)),
      nearestRateCount: 1,
      unavailableCount: 1,
    });
    const sum = await sumOfOperations(stopped, [operation("a", "-0.10")], true);
    expect(sum).toEqual({ currency: "EUR", amount: null, approximate: false, withoutRateCount: 0, count: 1 });
  });

  it("any set of chosen pairs: nothing chosen is zero", async () => {
    const sum = await sumOfOperations(inEuro, []);
    expect(sum.amount?.isZero()).toBe(true);
    expect(sum.count).toBe(0);
  });
});
