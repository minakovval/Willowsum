import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { loanMonths, splitLoanMonth } from "./index.ts";

/**
 * BUD-19@PoC FR 12: the split of a loan payment into interest («Відсотки за кредитами») and the debt's decrease
 * («Погашення боргу»). The calculation lives in `cashflow` (BUD-08@PoC FR 7), which the debt screens read.
 */
const eur = (a: string) => Money.of(a, "EUR");
const amounts = (splits: readonly ReturnType<typeof splitLoanMonth>[number][]) =>
  splits.map((s) => [s.interest.toDecimalString(), s.principal.toDecimalString()]);
const op = (id: string, date: string, amount: string, bankInterest = false) => ({
  id,
  date,
  amount: eur(amount),
  payment: !bankInterest,
  bankInterest,
});

describe("BUD-19@PoC FR 12: a loan payment is split into interest and principal", () => {
  it("BUD-19@PoC FR 12: the first payment of the month — interest = debt before × rate ÷ 12, half to even; the others lower the debt in full", () => {
    // 5 000 € at 24 %: 100,00 € of interest; the second payment of the month has none.
    const splits = splitLoanMonth({
      payments: [
        { date: "2026-11-05", amount: eur("250.00") },
        { date: "2026-11-20", amount: eur("40.00") },
      ],
      annualRate: "24",
      debtBefore: eur("5000.00"),
      bankInterest: false,
    });
    expect(amounts(splits)).toEqual([
      ["100", "150"],
      ["0", "40"],
    ]);
    // 1,00 € at 6 %: 0,005 → 0,00; 3,00 € → 0,015 → 0,02 (half to even).
    const rounded = (debt: string) =>
      splitLoanMonth({
        payments: [{ date: "2026-11-05", amount: eur("1.00") }],
        annualRate: "6",
        debtBefore: eur(debt),
        bankInterest: false,
      })[0]!.interest.toDecimalString();
    expect([rounded("1.00"), rounded("3.00")]).toEqual(["0", "0.02"]);
  });

  it("BUD-19@PoC FR 12: a payment less than the interest — the full interest is spending, the unpaid part is added to the debt", () => {
    const splits = splitLoanMonth({
      payments: [{ date: "2026-11-05", amount: eur("90.00") }],
      annualRate: "24",
      debtBefore: eur("5000.00"),
      bankInterest: false,
    });
    expect(amounts(splits)).toEqual([["100", "-10"]]);
  });

  it("BUD-19@PoC FR 12: without a rate the payment is not split and lowers the debt in full", () => {
    const splits = splitLoanMonth({
      payments: [{ date: "2026-11-05", amount: eur("250.00") }],
      annualRate: null,
      debtBefore: null,
      bankInterest: false,
    });
    expect(amounts(splits)).toEqual([["0", "250"]]);
  });

  it("BUD-19@PoC FR 12: the bank's interest operation of the month replaces the calculation; one that comes later cancels the calculated interest", () => {
    const rateOn = () => "24";
    const journal = new Map([["2026-11-05", eur("5000.00")]]);
    const before = loanMonths([op("p", "2026-11-05", "250.00")], rateOn, journal);
    expect(amounts(before[0]!.splits)).toEqual([["100", "150"]]);
    // The bank's operation arrives afterwards: no calculated interest, the whole payment lowers the debt.
    const after = loanMonths(
      [op("p", "2026-11-05", "250.00"), op("bank", "2026-11-30", "-98.40", true)],
      rateOn,
      journal,
    );
    expect(amounts(after[0]!.splits)).toEqual([["0", "250"]]);
    expect(after[0]!.bankInterest.map((o) => o.id)).toEqual(["bank"]);
  });

  it("BUD-19@PoC FR 12: the split of a payment in the loan's currency (GBP) stays in that currency (a transfer from another currency is not tested here)", () => {
    const gbp = (a: string) => Money.of(a, "GBP");
    const splits = splitLoanMonth({
      payments: [{ date: "2026-11-05", amount: gbp("120.00") }],
      annualRate: "12",
      debtBefore: gbp("1000.00"),
      bankInterest: false,
    });
    expect(splits[0]!.interest.currency).toBe("GBP");
    expect(splits[0]!.principal.currency).toBe("GBP");
    expect(amounts(splits)).toEqual([["10", "110"]]);
  });
});
