import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import { loanAmounts, type CashflowFlowReads, type CashflowReads } from "./index.ts";

/**
 * FIN-03@PoC FR 14, AC20 (the category part): the interest of a loan payment is spending in «Відсотки за кредитами»
 * (the category with the system key `loan-interest`), the rest of the payment is the debt's decrease. The report's
 * answer carries no categories, so the split's lines are read here; the API path is in test/fin03-loan-payment.it.test.ts.
 * Synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");

const categories = new Map<string, CashflowCategory>(
  (
    [
      { id: "groceries", kind: "expense", state: "active", mergedInto: null, systemKey: null },
      { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
    ] as const
  ).map((c) => [c.id, c] as const),
);

function reads(annualRate: string | null = "6"): CashflowFlowReads & Pick<CashflowReads, "categoriesOf"> {
  return {
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categoriesOf: async () => new Map<string, string>(),
    loans: async () => [
      {
        accountId: "loan",
        currency: "EUR",
        ledgerAccountId: "loan-wallet",
        openedOn: "2026-01-01",
        rates: [{ validFrom: null, annualRate }],
      },
    ],
    loanOperations: async () => [
      // The credit side of the confirmed pair: the month's first transfer of 800,00 € to the loan.
      {
        id: "credit",
        accountId: "loan",
        amount: eur("800.00"),
        date: "2026-09-05",
        source: "manual" as const,
      },
    ],
    debtsAt: async (_h, _l, dates) => dates.map(() => eur("30000.00")),
  };
}

describe("FIN-03@PoC FR 14: the interest line's category", () => {
  it("FIN-03@PoC AC20: 30 000,00 € at 6 %, the confirmed 800,00 € — 150,00 € of spending in «Відсотки за кредитами», 650,00 € lowers the debt (FLW-19@PoC FR 6)", async () => {
    const result = await loanAmounts(
      reads(),
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(result.spending.map((s) => [s.categoryId, s.amount.toDecimalString(), s.date])).toEqual([
      ["interest", "-150", "2026-09-05"],
    ]);
    expect(result.principal.map((p) => p.amount.toDecimalString())).toEqual(["650"]);
  });

  it("FIN-03@PoC FR 14: a side of a pair still awaiting confirmation is not a payment — nothing is split", async () => {
    const result = await loanAmounts(
      reads(),
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(["credit"]),
      categories,
    );
    expect(result.spending).toEqual([]);
    expect(result.principal).toEqual([]);
  });

  it("FIN-03@PoC FR 14: without a rate the payment is not split — no interest, the whole 800,00 € lowers the debt, the loan is listed as without a rate", async () => {
    const result = await loanAmounts(
      reads(null),
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(result.spending).toEqual([]);
    expect(result.principal.map((p) => p.amount.toDecimalString())).toEqual(["800"]);
    expect([...result.withoutRate]).toEqual(["loan"]);
  });
});
