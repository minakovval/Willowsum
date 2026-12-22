import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { budgetReads, type BudgetLoanInterest } from "./services.ts";

/**
 * #853 security review (FIN-01@poc FR 26, BUD-02@poc FR 9, FR 10, FR 14): the loans' interest in the budget's actuals —
 * asked for the caller's space only; the bank's operation on a budget account not counted a second time; nothing before
 * a proportional first period's `since`. Fake ports; synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");

function reads(loanInterest: BudgetLoanInterest) {
  return budgetReads({
    categories: { categories: async () => [] },
    accounts: { accounts: async () => [] },
    transactions: { firstDate: async () => null, lastDate: async () => null, inPeriod: async () => [] },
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
    loanInterest,
  });
}

describe("FIN-01@poc FR 26, BUD-02@poc FR 9: the loans' interest in the budget's reads", () => {
  it("FIN-01@poc FR 26, BUD-02@poc FR 10, FR 14: from `since` on, only the calculated interest of a loan that is a budget account — not a loan that is off, not the bank's operation (already among the transactions), nothing before `since`", async () => {
    const asked: string[] = [];
    const r = reads({
      async spending(householdId) {
        asked.push(householdId);
        return [
          {
            accountId: "budget-loan",
            categoryId: "interest",
            amount: eur("-60.00"),
            date: "2026-08-05",
            calculated: true,
          },
          {
            accountId: "budget-loan",
            categoryId: "interest",
            amount: eur("-57.00"),
            date: "2026-08-20",
            calculated: true,
          },
          {
            accountId: "loan-b",
            categoryId: "interest",
            amount: eur("-58.00"),
            date: "2026-08-21",
            calculated: false,
          },
          {
            accountId: "budget-loan",
            categoryId: "interest",
            amount: eur("-41.00"),
            date: "2026-08-22",
            calculated: false,
          },
        ];
      },
    });
    const fact = await r.amounts("space-1", ["budget-loan"], "2026-08", "EUR", "2026-08-10");
    expect(asked).toEqual(["space-1"]);
    expect(fact.amounts.map((a) => a.amount.toDecimalString())).toEqual(["-57"]);
  });
});
