import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterestAt,
  loanSpending,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * FIN-01@PoC FR 26 follow-ups of #849: the loans' calculated interest for «Борги» at several dates (BUD-19 FR 1, FR 7)
 * and for the budget's actuals (BUD-02 FR 9; lead decision 2026-11-30). «Кредит» 12 000,00 € at 6 %, the journal's debt
 * before each payment 12 000,00 € (a stub). Amounts in cents; synthetic data.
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

type Reads = CashflowFlowReads &
  Pick<CashflowReads, "accountIds" | "categoriesOf" | "categories" | "pendingTransferSides">;

function reads(
  operations: readonly CashflowLoanOperation[],
  adjustedOn: string | null,
  own: ReadonlyMap<string, string> = new Map(),
): Reads {
  return {
    accountIds: async () => ["current"],
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categories: async () => [...categories.values()],
    categoriesOf: async () => own,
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

const op = (
  id: string,
  cents: number,
  date: string,
  source: "manual" | "imported" = "manual",
): CashflowLoanOperation => ({
  id,
  accountId: "loan",
  amount: eur(cents),
  date,
  source,
});

const payments = [op("september", 65_000, "2026-09-05"), op("october", 65_000, "2026-10-05")];

describe("FIN-01@PoC FR 26, BUD-19@PoC FR 7: the carried interest at several dates, from one calculation", () => {
  it("FIN-01@PoC FR 26, BUD-19@PoC FR 7: before a payment nothing is carried; after it, its interest; at month ends the interest up to each", async () => {
    const at = await carriedLoanInterestAt(reads(payments, null), "space-1", [
      "2026-09-04",
      "2026-09-30",
      "2026-10-31",
    ]);
    // 60,00 in September; October on 12 000,00 + 60,00: 60,30.
    expect(at.map((m) => minor(m.get("loan-wallet")))).toEqual([undefined, "6000", "12030"]);
  });

  it("FIN-01@PoC FR 26, BUD-19@PoC FR 7: «Оновити залишок» on 2026-10-10 — a date before it carries the earlier interest (the journal does not hold the adjustment yet); a date on or after it, only later payments'", async () => {
    const at = await carriedLoanInterestAt(reads(payments, "2026-10-10"), "space-1", [
      "2026-09-30",
      "2026-10-10",
      "2026-10-31",
    ]);
    expect(at.map((m) => minor(m.get("loan-wallet")))).toEqual(["6000", undefined, undefined]);
  });

  it("FIN-01@PoC FR 26: no dates — no read", async () => {
    expect(await carriedLoanInterestAt(reads(payments, null), "space-1", [])).toEqual([]);
  });
});

describe("FIN-01@PoC FR 26, BUD-02@PoC FR 9: the loans' interest of the dates for the budget", () => {
  it("FIN-01@PoC FR 26, BUD-02@PoC FR 9: only the dates' interest, calculated in «Відсотки за кредитами», with the loan's account", async () => {
    const spending = await loanSpending(reads(payments, null), "space-1", "2026-10-01", "2026-10-31");
    expect(spending.map((s) => [s.accountId, s.categoryId, minor(s.amount), s.date, s.calculated])).toEqual([
      ["loan", "interest", "-6030", "2026-10-05", true],
    ]);
  });

  it("FIN-01@PoC FR 26, BUD-02@PoC FR 10: a month with the bank's imported interest operation — that operation, not calculated, instead of the calculation", async () => {
    const bank = op("bank", -5_800, "2026-10-20", "imported");
    const spending = await loanSpending(
      reads([...payments, bank], null, new Map([["bank", "interest"]])),
      "space-1",
      "2026-10-01",
      "2026-10-31",
    );
    expect(spending.map((s) => [s.accountId, s.categoryId, minor(s.amount), s.date, s.calculated])).toEqual([
      ["loan", "interest", "-5800", "2026-10-20", false],
    ]);
  });

  it("FIN-01@PoC FR 26, BUD-02@PoC FR 9: a window that ends before the month's payment has none of it", async () => {
    expect(await loanSpending(reads(payments, null), "space-1", "2026-10-01", "2026-10-04")).toEqual([]);
  });
});
