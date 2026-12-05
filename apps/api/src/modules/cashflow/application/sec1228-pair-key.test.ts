import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  cashflowReport,
  type CashflowConverted,
  type CashflowDeps,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
  type CashflowTransaction,
} from "./index.ts";

/**
 * Security review #1228: pair-key kill test. Issue #656 (follow-ups of BUD-08@PoC b) over fake reads: a flow with no rate, the 15-digit cap on a loan payment's
 * interest and principal, a payment from outside the budget, `empty`, a closed loan. Synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");
const H = "space-1";
const categories: CashflowCategory[] = [
  { id: "salary", kind: "income", state: "active", mergedInto: null, systemKey: "salary" },
  { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
];

interface World {
  transactions?: CashflowTransaction[];
  marks?: { goalId: string; amount: Money; date: string }[];
  loanOps?: CashflowLoanOperation[];
  /** Amounts that convert to null (no rate, or over the cap). */
  dropped?: (m: Money) => boolean;
  loanOptions?: ({ closed?: boolean } | undefined)[];
}

function deps(w: World): CashflowDeps {
  const reads: CashflowReads & CashflowFlowReads = {
    categories: async () => categories,
    accountIds: async () => ["current"],
    transactions: async () => w.transactions ?? [],
    categoriesOf: async () => new Map(w.transactions?.map((t) => [t.id, "salary"])),
    pendingTransferSides: async () => new Set(),
    convert: async (amounts): Promise<CashflowConverted> => {
      const values = amounts.map((a) => (w.dropped?.(a.amount) ? null : a.amount));
      return { values, nearestRateCount: 0, unavailableCount: values.filter((v) => v === null).length };
    },
    investmentAccountIds: async () => new Set(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => w.marks ?? [],
    goalSpends: async () => new Map(),
    loans: async (_h, options) => {
      w.loanOptions?.push(options);
      return [
        {
          accountId: "loan",
          currency: "EUR",
          ledgerAccountId: "loan-wallet",
          openedOn: "2026-01-01",
          rates: [{ validFrom: null, annualRate: "4.2" }],
        },
      ];
    },
    loanOperations: async (_h, _ids, from, to) =>
      (w.loanOps ?? []).filter((o) => o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur("120000.00")),
  };
  return { reads, currency: "EUR", today: async () => "2026-11-20" };
}

const op = (
  id: string,
  amount: string,
  date: string,
  fromAccountId?: string | null,
): CashflowLoanOperation => ({
  id,
  accountId: "loan",
  amount: eur(amount),
  date,
  source: "manual",
  ...(fromAccountId === undefined ? {} : { fromAccountId }),
});
const income = (id: string, amount: string, date: string): CashflowTransaction => ({
  id,
  amount: eur(amount),
  date,
  parts: null,
});

describe("sec1228: BUD-08@PoC FR 7 — the pair key of payments after the first one in a month", () => {
  const principalOnly = (m: Money) => m.amount.toFixed() === "100";

  it("BUD-08@PoC FR 7: two interest-free payments on one day are two pairs — dropping one keeps the other", async () => {
    // p1 carries the month's interest (420, principal 230); p2 and p3 are all principal, so no interest line sits
    // between them. A key counted from the spending lines would give p2 and p3 one key and drop both.
    const report = await cashflowReport(
      deps({
        transactions: [income("pay", "6000", "2026-09-01")],
        loanOps: [
          op("p1", "650.00", "2026-09-05"),
          op("p2", "100.00", "2026-09-06"),
          op("p3", "50.00", "2026-09-06"),
        ],
        dropped: principalOnly,
      }),
      H,
      ["2026-09"],
    );
    expect(report.months[0]!.expenses).toEqual(eur("420"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("280"));
    expect(report.unavailableCount).toBe(1);
  });
});
