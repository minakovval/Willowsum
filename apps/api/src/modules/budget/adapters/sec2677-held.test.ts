import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { spendable } from "../domain/index.ts";
import { budgetReads } from "./http/services.ts";
import { createBudgetObligations } from "./obligations.ts";

/** Security review of #2677 (BUD-03@poc FR 5): the amounts a paid loan holds, over fake ports; synthetic data. */
const eur = (a: string) => Money.of(a, "EUR");

interface Loan {
  readonly id: string;
  readonly payment: string;
  /** The journal debt today, after the payments. */
  readonly debt: string;
  readonly received?: string;
  /** Calculated interest carried: before the month, and today. */
  readonly carried?: readonly [string, string];
}

const fx = {
  total: async (xs: readonly { amount: Money; date: string | null }[], currency: string) => ({
    currency,
    total: null,
    approximate: false,
    nearestRateCount: 0,
    staleRateCount: 0,
    unavailableCount: 0,
    restricted: false,
    rateStale: false,
    items: xs.map((x) => ({ kind: "reporting-currency" as const, original: x.amount, value: x.amount })),
  }),
};

const month = (loans: readonly Loan[], asked: unknown[] = []) =>
  createBudgetObligations({
    recurring: { chargesIn: async () => [] },
    credit: {
      list: async () =>
        loans.map((l) => ({
          accountId: l.id,
          kind: "loan" as const,
          name: "x",
          subaccounts: [
            { id: `s-${l.id}`, currency: "EUR", ledgerAccountId: `j-${l.id}`, balanceDate: "2026-01-01" },
          ],
        })),
    },
    liabilities: {
      forAccount: async (_h, id) => ({
        id: `l-${id}`,
        accountId: id,
        kind: "loan" as const,
        currency: "EUR",
        annualRate: "6",
        monthlyPayment: eur(loans.find((l) => l.id === id)!.payment),
        creditLimit: null,
        gracePeriodDays: null,
        rateVariable: false,
      }),
    },
    payments: {
      paidIn: async (_h, ids) => new Set(ids.filter((id) => loans.find((l) => l.id === id)!.received)),
      totalsIn: async (h, ids, from, to) => {
        asked.push([h, [...ids], from, to]);
        return new Map(ids.map((id) => [id, [eur(loans.find((l) => l.id === id)!.received!)]]));
      },
    },
    fx,
    debts: {
      ledger: {
        balanceAt: async (_h, journal) => eur(loans.find((l) => `j-${l.id}` === journal)!.debt),
      },
      interest: {
        carriedAt: async (_h, dates) =>
          dates.map(
            (d) =>
              new Map(
                loans
                  .filter((l) => l.carried)
                  .map((l) => [`j-${l.id}`, eur(l.carried![d < "2026-09-01" ? 0 : 1])]),
              ),
          ),
      },
    },
  }).month("h", "2026-09", "EUR", undefined, "2026-09-20");

const held = async (loans: readonly Loan[]) =>
  (await month(loans))!.debtMinimums.map((d) => [d.accountId, d.paid, d.held?.toDecimalString() ?? null]);

describe("security review of #2677: what a paid loan holds", () => {
  it("BUD-03@poc FR 5: each paid loan has its own held amount beside unpaid and repaid ones", async () => {
    expect(
      await held([
        { id: "unpaid", payment: "100", debt: "9000" },
        { id: "a", payment: "200", debt: "9000", received: "200" },
        { id: "nothing-owed", payment: "250", debt: "-50", received: "50" },
        { id: "b", payment: "300", debt: "0", received: "120" },
      ]),
    ).toEqual([
      ["unpaid", false, null],
      ["a", true, "200"],
      ["nothing-owed", true, null],
      ["b", true, "120"],
    ]);
  });

  it("BUD-03@poc FR 5: only the month's calculated interest leaves the debt before the payments, to the cent", async () => {
    // Before the month 500.10 with 40 of it carried interest; 2.05 more in the month; 502.15 paid.
    expect(
      await held([{ id: "a", payment: "800", debt: "-42.05", received: "502.15", carried: ["40", "42.05"] }]),
    ).toEqual([["a", true, "500.1"]]);
  });

  it("BUD-03@poc FR 5: the payments are read for the same space, to today — as the debt is", async () => {
    const asked: unknown[] = [];
    await month([{ id: "a", payment: "200", debt: "9000", received: "200" }], asked);
    expect(asked).toEqual([["h", ["a"], "2026-09-01", "2026-09-20"]]);
  });

  it("BUD-03@poc FR 5: the interest taken off is the budget accounts' own, from the budget's first day", async () => {
    const row = (accountId: string, amount: string, date: string) => ({
      accountId,
      categoryId: null,
      amount: eur(amount),
      date,
      calculated: true,
    });
    const reads = budgetReads({
      categories: { categories: async () => [] },
      accounts: { accounts: async () => [] },
      transactions: { firstDate: async () => null, lastDate: async () => null, inPeriod: async () => [] },
      categorization: { categoriesOf: async () => new Map() },
      fx,
      loanInterest: {
        spending: async () => [
          row("loan", "-10", "2026-09-09"),
          row("loan", "-20.10", "2026-09-10"),
          row("loan", "-0.20", "2026-09-15"),
          row("outside", "-40", "2026-09-15"),
          row("loan", "-1000000000000000", "2026-09-16"),
        ],
      },
    });
    const read = await reads.loanInterest!("h", ["loan"], "2026-09", "EUR", "2026-09-10");
    expect([...read].map(([id, m]) => [id, m.toDecimalString()])).toEqual([["loan", "20.3"]]);
  });

  it("BUD-03@poc FR 2, FR 5: the held cents stay exact in the sum", async () => {
    const zero = Money.zero("EUR");
    const s = spendable({
      today: "2026-09-20",
      period: "2026-09",
      incomePlan: eur("1000"),
      incomeActual: zero,
      incomeExpected: zero,
      lines: [],
      outsidePlan: eur("0.1"),
      obligations: {
        recurring: [],
        debtMinimums: [{ accountId: "a", amount: eur("333.33"), paid: true, held: eur("333.33") }],
      },
      loanInterest: new Map([["a", eur("0.1")]]),
      goalContributions: zero,
      plannedExpenses: zero,
      plannedSavings: zero,
    });
    expect([s.regularPayments.toDecimalString(), s.amount.toDecimalString()]).toEqual(["333.23", "666.67"]);
  });

  it("BUD-03@poc FR 5: a month's inflows beyond the money type give no figure, never a 500", async () => {
    const huge = "9".repeat(20);
    await expect(month([{ id: "a", payment: "200", debt: huge, received: huge }])).resolves.toBeDefined();
  });
});
