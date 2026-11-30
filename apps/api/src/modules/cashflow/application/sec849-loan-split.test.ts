import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterest,
  loanAmounts,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * FIN-01@PoC FR 26 (security review of #849): «Оновити залишок» on the very day of a payment — the adjustment holds that
 * payment and the interest before it, so nothing calculated on or before it is added to the debt again, and the next
 * month's interest is still on the debt that includes the earlier months' interest (the journal before a same-day
 * adjustment does not hold it yet). Amounts in cents; synthetic data.
 */
const eur = (cents: number) => Money.of(new Decimal(cents).div(100), "EUR");
const minor = (m: Money | undefined) => (m === undefined ? undefined : m.amount.times(100).toFixed(0));

const categories = new Map<string, CashflowCategory>(
  (
    [
      { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
    ] as const
  ).map((c) => [c.id, c] as const),
);

type Reads = CashflowFlowReads & Pick<CashflowReads, "categoriesOf" | "categories" | "pendingTransferSides">;

function reads(operations: readonly CashflowLoanOperation[], adjustedOn: string | null): Reads {
  return {
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categories: async () => [...categories.values()],
    categoriesOf: async () => new Map(),
    pendingTransferSides: async () => new Set<string>(),
    loans: async () => [
      {
        accountId: "loan",
        currency: "EUR",
        ledgerAccountId: "loan-wallet",
        openedOn: "2026-01-01",
        adjustedOn,
        rates: [{ validFrom: null, annualRate: "6" }],
      },
    ],
    loanOperations: async (_h, _ids, from, to) => operations.filter((o) => o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur(1_200_000)),
  };
}

const op = (id: string, cents: number, date: string): CashflowLoanOperation => ({
  id,
  accountId: "loan",
  amount: eur(cents),
  date,
  source: "manual",
});

const operations = [op("september", 65_000, "2026-09-05"), op("october", 65_000, "2026-10-05")];

describe("FIN-01@PoC FR 26: «Оновити залишок» on the day of a payment", () => {
  it("FIN-01@PoC FR 26: a payment on the adjustment's own date is in the adjustment — its interest is not added to the debt again", async () => {
    const carried = await carriedLoanInterest(reads(operations, "2026-10-05"), "space-1", "2026-11-19");
    expect(carried.get("loan-wallet")).toBeUndefined();
  });

  it("FIN-01@PoC FR 26: the month's interest on the adjustment's own date is on the journal before it plus the earlier months' interest — (12 000,00 + 60,00) × 6 % ÷ 12 = 60,30 €", async () => {
    const split = await loanAmounts(
      reads(operations, "2026-10-05"),
      "space-1",
      "2026-10-01",
      "2026-10-31",
      async () => new Set(),
      categories,
    );
    expect(split.spending.map((s) => minor(s.amount))).toEqual(["-6030"]);
    expect(split.principal.map((p) => minor(p.amount))).toEqual(["58970"]);
  });
});
