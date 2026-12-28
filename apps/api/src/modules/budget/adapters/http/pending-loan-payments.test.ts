import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { budgetReads, type BudgetPendingLoanPayments } from "./services.ts";

/**
 * BUD-02@poc FR 12, AC 33 (owner decision 2026-12-28): a proposed pair into a «Кредит» account is not spending before
 * the confirmation — in the month's actuals and the history window. Fake ports; synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");
const row = (id: string, amount: string) => ({
  id,
  accountId: "current",
  amount: eur(amount),
  date: "2026-09-05",
  parts: null,
});

function reads(ids: readonly string[], pendingLoanPayments: BudgetPendingLoanPayments) {
  return budgetReads({
    categories: { categories: async () => [] },
    accounts: { accounts: async () => [] },
    transactions: {
      firstDate: async () => null,
      lastDate: async () => null,
      inPeriod: async () =>
        [row("loan-out", "-650.00"), row("loan-in", "650.00"), row("plain-out", "-40.00")].filter((r) =>
          ids.includes(r.id),
        ),
    },
    categorization: { categoriesOf: async () => new Map() },
    fx: {
      total: async (xs) => ({
        currency: "EUR",
        total: null,
        approximate: false,
        nearestRateCount: 0,
        staleRateCount: 0,
        unavailableCount: 0,
        restricted: false,
        rateStale: false,
        items: xs.map((x) => ({ kind: "reporting-currency" as const, original: x.amount, value: x.amount })),
      }),
    },
    pendingLoanPayments,
  });
}

const amounts = (xs: { amounts: readonly { amount: Money }[] }) =>
  xs.amounts.map((a) => a.amount.toDecimalString());

describe("BUD-02@poc FR 12: an unconfirmed loan payment in the budget's reads", () => {
  it("BUD-02@poc FR 12, AC33: both sides of a proposed loan pair are left out of the month and of the window; a proposed pair of another kind still counts", async () => {
    const asked: string[] = [];
    // «plain-out» is a side of an ordinary proposed pair: the port does not name it.
    const r = reads(["loan-out", "loan-in", "plain-out"], {
      async of(householdId) {
        asked.push(householdId);
        return new Set(["loan-out", "loan-in"]);
      },
    });
    expect(amounts(await r.amounts("space-1", ["acc"], "2026-09", "EUR"))).toEqual(["-40"]);
    expect(amounts(await r.window("space-1", ["acc"], "2026-07-01", "2026-09-30", "EUR"))).toEqual(["-40"]);
    expect(asked).toEqual(["space-1", "space-1"]);
  });

  it("BUD-02@poc FR 12: no transactions — the unconfirmed payments are not asked", async () => {
    let calls = 0;
    const r = reads([], {
      async of() {
        calls += 1;
        return new Set();
      },
    });
    expect(amounts(await r.amounts("space-1", ["acc"], "2026-09", "EUR"))).toEqual([]);
    expect(calls).toBe(0);
  });
});
