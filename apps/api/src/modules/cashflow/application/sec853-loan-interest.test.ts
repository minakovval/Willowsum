import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  loanSpending,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * #853 security review (FIN-01@PoC FR 26, BUD-02@PoC FR 9): the bank's own interest operation reaches the budget only
 * in the dates asked — `calculateLoans` reads every operation since the loan's opening, so the window is `loanSpending`'s
 * own guard. «Кредит» 12 000,00 € at 6 %; synthetic data, amounts in cents.
 */
const eur = (cents: number) => Money.of(new Decimal(cents).div(100), "EUR");
const minor = (m: Money) => m.amount.times(100).toFixed(0);

type Reads = CashflowFlowReads &
  Pick<CashflowReads, "accountIds" | "categoriesOf" | "categories" | "pendingTransferSides">;

function reads(operations: readonly CashflowLoanOperation[], own: ReadonlyMap<string, string>): Reads {
  return {
    accountIds: async () => ["current"],
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categories: async () => [
      { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
    ],
    categoriesOf: async () => own,
    pendingTransferSides: async () => new Set<string>(),
    loans: async () => [
      {
        accountId: "loan",
        currency: "EUR",
        ledgerAccountId: "loan-wallet",
        openedOn: "2026-01-01",
        adjustedOn: null,
        rates: [{ validFrom: null, annualRate: "6" }],
      },
    ],
    loanOperations: async (_h, _ids, from, to) => operations.filter((o) => o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur(1_200_000)),
  };
}

const op = (
  id: string,
  cents: number,
  date: string,
  source: "manual" | "imported" = "manual",
): CashflowLoanOperation => ({ id, accountId: "loan", amount: eur(cents), date, source });

describe("FIN-01@PoC FR 26, BUD-02@PoC FR 9: the bank's interest operation of another month is not the window's spending", () => {
  it("FIN-01@PoC FR 26, BUD-02@PoC FR 9: September's bank interest (−58,00 €) stays out of October; October has only its own calculated 60,00 €", async () => {
    const operations = [
      op("september", 65_000, "2026-09-05"),
      op("bank-september", -5_800, "2026-09-20", "imported"),
      op("october", 65_000, "2026-10-05"),
    ];
    const spending = await loanSpending(
      reads(operations, new Map([["bank-september", "interest"]])),
      "space-1",
      "2026-10-01",
      "2026-10-31",
    );
    expect(spending.map((s) => [minor(s.amount), s.date, s.calculated])).toEqual([
      ["-6000", "2026-10-05", true],
    ]);
  });
});
