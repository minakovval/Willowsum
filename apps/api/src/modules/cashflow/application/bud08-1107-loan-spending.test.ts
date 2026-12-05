import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterestAt,
  cashflowReport,
  loanSpending,
  type CashflowConverted,
  type CashflowFlowReads,
  type CashflowLoan,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * Issue #1107 (follow-up of #1106, BUD-08@PoC FR 7, FR 12; FIN-01@PoC FR 26): the budget's actuals of «Відсотки за
 * кредитами» (`loanSpending`) count the same loan payments as «Грошовий потік» — the closed loans' past payments too, and
 * not a payment from an account outside the budget. The debt (`carried*`) still takes every payment, whatever its source.
 * Fake reads; synthetic data; amounts in EUR with cents.
 */
const eur = (a: string) => Money.of(a, "EUR");
const H = "space-1";
const categories: CashflowCategory[] = [
  { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
];
const loanOf = (accountId: string): CashflowLoan => ({
  accountId,
  currency: "EUR",
  ledgerAccountId: `${accountId}-wallet`,
  openedOn: "2026-01-01",
  rates: [{ validFrom: null, annualRate: "4.2" }],
});

/** «loan» is active; «old-loan» is closed — the accounts module lists it only with `closed`. */
function world(ops: CashflowLoanOperation[], seen: ({ closed?: boolean } | undefined)[] = []) {
  const reads: CashflowReads & CashflowFlowReads = {
    categories: async () => categories,
    accountIds: async () => ["current", "loan", "old-loan"],
    transactions: async () => [],
    categoriesOf: async () => new Map(),
    pendingTransferSides: async () => new Set(),
    convert: async (amounts): Promise<CashflowConverted> => ({
      values: amounts.map((a) => a.amount),
      nearestRateCount: 0,
      unavailableCount: 0,
    }),
    investmentAccountIds: async () => new Set(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    loans: async (_h, options) => {
      seen.push(options);
      return options?.closed ? [loanOf("loan"), loanOf("old-loan")] : [loanOf("loan")];
    },
    loanOperations: async (_h, ids, from, to) =>
      ops.filter((o) => ids.includes(o.accountId) && o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur("120000.00")),
  };
  return reads;
}

const pay = (
  id: string,
  accountId: string,
  date: string,
  fromAccountId: string | null,
): CashflowLoanOperation => ({
  id,
  accountId,
  amount: eur("650.00"),
  date,
  source: "manual",
  fromAccountId,
});

/** The budget's actual: the calculated interest of the month, negative (spending). */
async function budgetInterest(reads: ReturnType<typeof world>, from: string, to: string) {
  return (await loanSpending(reads, H, from, to))
    .filter((l) => l.calculated)
    .reduce((sum, l) => sum.plus(l.amount), eur("0"));
}

describe("#1107: BUD-08@PoC FR 12 — a payment from an account outside the budget", () => {
  it("BUD-08@PoC FR 12: loanSpending leaves out a payment from an account outside the budget, as «Грошовий потік» does", async () => {
    const reads = world([pay("p", "loan", "2026-09-05", "savings")]);
    expect(await loanSpending(reads, H, "2026-09-01", "2026-09-30")).toEqual([]);
    const report = await cashflowReport({ reads, currency: "EUR", today: async () => "2026-11-20" }, H, [
      "2026-09",
    ]);
    expect(report.months[0]!.expenses).toEqual(eur("0"));
  });

  it("BUD-08@PoC FR 12: a payment from a budget account (or one entered on the loan's account) still gives its interest: 420,00 EUR", async () => {
    for (const from of ["current", null]) {
      const spent = await loanSpending(
        world([pay("p", "loan", "2026-09-05", from)]),
        H,
        "2026-09-01",
        "2026-09-30",
      );
      expect(spent).toEqual([
        {
          accountId: "loan",
          categoryId: "interest",
          amount: eur("-420.00"),
          date: "2026-09-05",
          calculated: true,
        },
      ]);
    }
  });

  it("BUD-08@PoC FR 12: the debt still takes the payment from outside — carried interest 420,00 EUR on the loan's wallet", async () => {
    const [carried] = await carriedLoanInterestAt(world([pay("p", "loan", "2026-09-05", "savings")]), H, [
      "2026-09-30",
    ]);
    expect(carried!.get("loan-wallet")).toEqual(eur("420.00"));
  });
});

describe("#1107: BUD-08@PoC FR 7 — a closed loan's past payments", () => {
  it("BUD-08@PoC FR 7: loanSpending reads the closed loans too — a payment to a loan closed later keeps its 420,00 EUR", async () => {
    const seen: ({ closed?: boolean } | undefined)[] = [];
    const spent = await loanSpending(
      world([pay("p", "old-loan", "2026-09-05", "current")], seen),
      H,
      "2026-09-01",
      "2026-09-30",
    );
    expect(seen).toEqual([{ closed: true }]);
    expect(spent.map((l) => [l.accountId, l.amount])).toEqual([["old-loan", eur("-420.00")]]);
  });

  it("BUD-08@PoC FR 7: the debt reads the active loans only (lead decision 2026-12-04)", async () => {
    const seen: ({ closed?: boolean } | undefined)[] = [];
    await carriedLoanInterestAt(world([pay("p", "loan", "2026-09-05", "current")], seen), H, ["2026-09-30"]);
    expect(seen).toEqual([undefined]);
  });
});

describe("#1107: BUD-08@PoC FR 7, FR 12 — the budget's interest actual equals «Грошовий потік» for the same month", () => {
  it("BUD-08@PoC FR 7: active and closed loans, a payment from outside the budget — the two say the same: 420,00 EUR, and 840,00 EUR without the payment from outside", async () => {
    const reads = world([
      pay("a", "loan", "2026-09-05", "current"),
      // From the savings account (outside the budget): the month's first payment of this loan, so no interest counted.
      pay("b", "old-loan", "2026-09-03", "savings"),
      pay("c", "old-loan", "2026-09-10", "current"),
      pay("d", "old-loan", "2026-08-10", "current"),
    ]);
    const report = await cashflowReport({ reads, currency: "EUR", today: async () => "2026-11-20" }, H, [
      "2026-09",
    ]);
    const actual = await budgetInterest(reads, "2026-09-01", "2026-09-30");
    expect(actual.negated()).toEqual(report.months[0]!.expenses);
    // 420,00 of «loan»; «old-loan»'s September interest went with the payment from outside (its first), August's is
    // another month: 420,00 + 0,00. A September of «old-loan» paid from the budget alone would add 420,00.
    expect(actual).toEqual(eur("-420.00"));
    const both = world([
      pay("a", "loan", "2026-09-05", "current"),
      pay("c", "old-loan", "2026-09-10", "current"),
    ]);
    const bothReport = await cashflowReport(
      { reads: both, currency: "EUR", today: async () => "2026-11-20" },
      H,
      ["2026-09"],
    );
    expect((await budgetInterest(both, "2026-09-01", "2026-09-30")).negated()).toEqual(
      bothReport.months[0]!.expenses,
    );
    expect(bothReport.months[0]!.expenses).toEqual(eur("840.00"));
  });
});
