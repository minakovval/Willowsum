import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { paidLoanInterest } from "../application/index.ts";
import { spendable } from "../domain/index.ts";
import { budgetReads, type BudgetLoanInterest } from "./http/services.ts";
import { createBudgetObligations } from "./obligations.ts";

/**
 * BUD-03@poc (owner decision 2026-12-28): a loan's paid monthly payment keeps lowering «Можна витратити», so the sum is
 * the same before and after paying. The obligations adapter, the budget's reads and `spendable()` over fake ports;
 * synthetic data. 1 USD = 0,90 EUR at any date but 2026-09-05, when it is 0,80 EUR.
 */
const eur = (a: string) => Money.of(a, "EUR");
const usd = (a: string) => Money.of(a, "USD");

interface World {
  /** The journal debt of the loan's wallet before the month. */
  debt: Money;
  payment: Money;
  /** The money that came into the loan account. */
  paid?: { amount: Money; date: string };
  /** A second payment into the loan account in the same month. */
  extra?: { amount: Money; date: string };
  /** The calculated interest of the month (cashflow), or the bank's own interest operation on the loan's account. */
  interest?: { amount: Money; date: string; bank?: boolean };
  /** A side of a proposed, not confirmed pair: no calculated interest yet. */
  proposed?: boolean;
  /** The loan is a budget account. */
  inBudget?: boolean;
  from?: string;
  withDebts?: boolean;
}

const rateOn = (date: string | null) => (date === "2026-09-05" ? "0.8" : "0.9");

const fx = {
  total: async (xs: readonly { amount: Money; date: string | null }[]) => ({
    currency: "EUR",
    total: null,
    approximate: false,
    nearestRateCount: 0,
    staleRateCount: 0,
    unavailableCount: 0,
    restricted: false,
    rateStale: false,
    items: xs.map((x) => ({
      kind: "reporting-currency" as const,
      original: x.amount,
      value: x.amount.currency === "EUR" ? x.amount : eur(x.amount.amount.times(rateOn(x.date)).toFixed()),
    })),
  }),
};

async function sum(w: World) {
  const currency = w.payment.currency;
  const inDates = (date: string, from: string, to: string) => date >= from && date <= to;
  const calculated = w.interest && !w.interest.bank && !w.proposed ? w.interest : null;
  const bank = w.interest?.bank ? w.interest : null;
  const payments = [w.paid, w.extra].filter((p) => p !== undefined);
  const obligations = (await createBudgetObligations({
    recurring: { chargesIn: async () => [] },
    credit: {
      list: async () => [
        {
          accountId: "loan",
          kind: "loan" as const,
          name: "x",
          subaccounts: [{ id: "s", currency, ledgerAccountId: "j", balanceDate: "2026-01-01" }],
        },
      ],
    },
    liabilities: {
      forAccount: async () => ({
        id: "l",
        accountId: "loan",
        kind: "loan" as const,
        currency,
        annualRate: "6",
        monthlyPayment: w.payment,
        creditLimit: null,
        gracePeriodDays: null,
        rateVariable: false,
      }),
    },
    payments: {
      paidIn: async (_h, ids, from, to) =>
        new Set(payments.some((p) => inDates(p.date, from, to)) ? ids : []),
      totalsIn: async (_h, ids, from, to) => {
        const received = payments.filter((p) => inDates(p.date, from, to)).map((p) => p.amount);
        return new Map(received.length ? ids.map((id) => [id, received]) : []);
      },
    },
    fx,
    ...(w.withDebts === false
      ? {}
      : {
          debts: {
            ledger: {
              balanceAt: async (_h: string, _a: string, date: string) => {
                let owed = w.debt;
                if (bank && bank.date <= date) owed = owed.plus(bank.amount);
                for (const p of payments) if (p.date <= date) owed = owed.minus(p.amount);
                return owed;
              },
            },
            interest: {
              carriedAt: async (_h: string, dates: readonly string[]) =>
                dates.map(
                  (date) => new Map(calculated && calculated.date <= date ? [["j", calculated.amount]] : []),
                ),
            },
          },
        }),
  }).month("h", "2026-09", "EUR", w.from, "2026-09-20"))!;

  const loanInterest: BudgetLoanInterest = {
    spending: async (_h, _from, _to, options) =>
      [
        ...(calculated ? [{ i: calculated, calculated: true }] : []),
        ...(bank && (options?.budgetBankRows === true || w.inBudget === false)
          ? [{ i: bank, calculated: false }]
          : []),
      ].map(({ i, calculated }) => ({
        accountId: "loan",
        categoryId: null,
        amount: i.amount.negated(),
        date: i.date,
        calculated,
      })),
  };
  const accountIds = w.inBudget === false ? ["current"] : ["current", "loan"];
  const reads = budgetReads({
    categories: { categories: async () => [] },
    accounts: { accounts: async () => [] },
    transactions: {
      firstDate: async () => null,
      lastDate: async () => null,
      inPeriod: async (_h, ids) =>
        bank && ids.includes("loan")
          ? [{ id: "bank", accountId: "loan", amount: bank.amount.negated(), date: bank.date, parts: null }]
          : [],
    },
    categorization: { categoriesOf: async () => new Map() },
    fx,
    loanInterest,
  });
  const counted = await reads.amounts("h", accountIds, "2026-09", "EUR", w.from);
  const spent = counted.amounts.reduce((t, a) => t.minus(a.amount), Money.zero("EUR"));
  const inBudgetSpending = await paidLoanInterest(
    { reads },
    "h",
    accountIds,
    "2026-09",
    "EUR",
    w.from,
    obligations,
  );
  const s = spendable({
    today: "2026-09-20",
    period: "2026-09",
    incomePlan: eur("3000"),
    incomeActual: Money.zero("EUR"),
    incomeExpected: Money.zero("EUR"),
    lines: [],
    outsidePlan: spent,
    obligations,
    loanInterest: inBudgetSpending,
    goalContributions: Money.zero("EUR"),
    plannedExpenses: Money.zero("EUR"),
    plannedSavings: Money.zero("EUR"),
  });
  return {
    amount: s.amount.toDecimalString(),
    regular: s.regularPayments.toDecimalString(),
    paidLoans: s.paidLoans.map((p) => p.amount.toDecimalString()),
    spent: spent.toDecimalString(),
    minimums: obligations.debtMinimums.map((d) => [d.amount.toDecimalString(), d.paid]),
  };
}

const base: World = { debt: eur("12000"), payment: eur("800") };
const paid = { amount: eur("800"), date: "2026-09-05" };
const interest = { amount: eur("60"), date: "2026-09-05" };

describe("BUD-03@poc: a paid loan payment keeps lowering «Можна витратити» (owner decision 2026-12-28)", () => {
  it("BUD-03@poc AC12: a proposed, not confirmed pair — the sum is as before paying", async () => {
    const before = await sum(base);
    const after = await sum({ ...base, paid, interest, proposed: true });
    expect([before.amount, after.amount]).toEqual(["2200", "2200"]);
    expect(after.paidLoans).toEqual(["800"]);
  });

  it("BUD-03@poc AC12, AC13: a confirmed pair — the 60 € of interest is in «Витрачено», the breakdown holds 740 €; «Розподіл» keeps 800 €", async () => {
    const after = await sum({ ...base, paid, interest });
    expect(after).toMatchObject({ amount: "2200", regular: "740", spent: "60", paidLoans: ["740"] });
    expect(after.minimums).toEqual([["800", true]]);
  });

  it("BUD-03@poc AC13: the bank's own interest operation of a budget loan is not taken twice", async () => {
    const after = await sum({ ...base, paid, interest: { ...interest, bank: true } });
    expect(after).toMatchObject({ amount: "2200", spent: "60", paidLoans: ["740"] });
  });

  it("BUD-03@poc FR 2: a loan outside the budget — its calculated interest is not spending, the whole 800 € is held", async () => {
    const after = await sum({ ...base, paid, interest, inBudget: false });
    // The budget's reads leave the interest of an account outside the budget out of «Витрачено».
    expect(after).toMatchObject({ amount: "2200", spent: "0", paidLoans: ["800"] });
  });

  it("BUD-03@poc FR 5: a payment smaller than the interest — nothing more is held, never below 0", async () => {
    const after = await sum({
      ...base,
      payment: eur("50"),
      paid: { amount: eur("50"), date: "2026-09-05" },
      interest,
    });
    expect(after).toMatchObject({ regular: "0", spent: "60", paidLoans: [] });
  });

  it("BUD-03@poc FR 5: a partial, early or extra payment does not change what is held", async () => {
    for (const amount of ["100", "800", "5000"])
      expect((await sum({ ...base, paid: { amount: eur(amount), date: "2026-09-01" } })).amount, amount).toBe(
        "2200",
      );
  });

  it("BUD-03@poc FR 5: the last payment, smaller than the monthly one, holds what was owed before it", async () => {
    const w: World = { ...base, debt: eur("500") };
    const before = await sum(w);
    const after = await sum({ ...w, paid: { amount: eur("500"), date: "2026-09-05" }, interest });
    expect([before.amount, after.amount]).toEqual(["2500", "2500"]);
    expect(after).toMatchObject({ spent: "60", paidLoans: ["440"] });
    expect(after.minimums).toEqual([["800", true]]);
  });

  it("BUD-03@poc FR 5: without the debts' port — the monthly payment in full", async () => {
    const after = await sum({
      ...base,
      debt: eur("500"),
      paid: { amount: eur("500"), date: "2026-09-05" },
      withDebts: false,
    });
    expect(after.paidLoans).toEqual(["800"]);
  });

  it("BUD-03@poc FR 5: a payment made before the budget started is not held", async () => {
    const after = await sum({ ...base, paid, from: "2026-09-10" });
    expect(after).toMatchObject({ amount: "3000", paidLoans: [] });
  });

  it("BUD-03@poc FR 5: paid before the budget started, an extra payment after it holds nothing", async () => {
    const after = await sum({
      ...base,
      paid,
      extra: { amount: eur("100"), date: "2026-09-15" },
      from: "2026-09-10",
    });
    expect(after).toMatchObject({ amount: "3000", paidLoans: [] });
  });

  it("BUD-03@poc FR 5: a payment dated after today — the sum is as before paying", async () => {
    for (const debt of ["12000", "500"]) {
      const w: World = { ...base, debt: eur(debt) };
      const before = await sum(w);
      const after = await sum({ ...w, paid: { amount: eur("500"), date: "2026-09-25" } });
      expect([after.amount, after.paidLoans], debt).toEqual([before.amount, [before.minimums[0]![0]]]);
    }
  });

  it("BUD-03@poc FR 5: several payments in one month hold the monthly payment once, or the whole smaller debt", async () => {
    const two = {
      paid: { amount: eur("300"), date: "2026-09-05" },
      extra: { amount: eur("200"), date: "2026-09-15" },
    };
    expect(await sum({ ...base, ...two })).toMatchObject({ amount: "2200", paidLoans: ["800"] });
    // 500 owed before the two payments — the last payment.
    expect(await sum({ ...base, ...two, debt: eur("500") })).toMatchObject({
      amount: "2500",
      paidLoans: ["500"],
    });
  });

  it("BUD-03@poc AC12: a loan in another currency — the same sum before and after, the interest at its date's rate", async () => {
    const w: World = { debt: usd("12000"), payment: usd("800") };
    const before = await sum(w);
    const after = await sum({
      ...w,
      paid: { amount: usd("800"), date: "2026-09-05" },
      interest: { amount: usd("60"), date: "2026-09-05" },
    });
    expect([before.amount, after.amount]).toEqual(["2280", "2280"]);
    // 800 × 0,90 − 60 × 0,80.
    expect(after).toMatchObject({ spent: "48", paidLoans: ["672"] });
  });
});
