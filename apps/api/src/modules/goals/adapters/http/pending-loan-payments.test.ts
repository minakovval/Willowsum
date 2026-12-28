import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { goalReads, type GoalPendingLoanPayments } from "./services.ts";

/**
 * BUD-05@poc FR 10, AC 17 (owner decision 2026-12-28): a proposed pair into a «Кредит» account is not spending before
 * the confirmation — it is neither in the cushion's sum nor the first expense of the window. Fake ports; synthetic data.
 */
const row = (id: string, amount: string, date: string) => ({
  id,
  amount: Money.of(amount, "EUR"),
  date,
  parts: null,
  oneOff: false,
});

async function expenses(
  rows: readonly ReturnType<typeof row>[],
  pendingLoanPayments: GoalPendingLoanPayments,
) {
  const reads = goalReads({
    transactions: {
      countedLastDate: async () => null,
      countedInWindow: async () => rows,
      spendCandidates: async () => ({ items: [], count: 0 }),
    },
    categorization: { categoriesOf: async () => new Map() },
    categories: { categories: async () => [] },
    fx: {
      total: async (xs) => ({
        currency: "EUR",
        total: Money.zero("EUR"),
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
  return reads.expenses("space-1", { from: "2026-04-01", to: "2026-09-30" }, "EUR");
}

describe("BUD-05@poc FR 10: an unconfirmed loan payment in the cushion's reads", () => {
  it("BUD-05@poc FR 10, AC 17: a proposed loan pair is not spending and starts no history; a proposed pair of another kind still counts", async () => {
    const r = await expenses(
      [
        row("loan-out", "-650.00", "2026-04-05"),
        row("loan-in", "650.00", "2026-04-05"),
        row("plain-out", "-40.00", "2026-06-05"),
      ],
      { of: async () => new Set(["loan-out", "loan-in"]) },
    );
    expect(r.total?.toDecimalString()).toBe("40");
    expect(r.firstDate).toBe("2026-06-05");
  });

  it("BUD-05@poc FR 10: no transactions — the unconfirmed payments are not asked", async () => {
    let calls = 0;
    await expenses([], {
      async of() {
        calls += 1;
        return new Set();
      },
    });
    expect(calls).toBe(0);
  });
});
