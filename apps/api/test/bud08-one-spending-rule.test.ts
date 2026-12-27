import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { categoryTotals, type BudgetCategory } from "../src/modules/budget/domain/index.ts";
import { monthFigures, type CashflowCategory } from "../src/modules/cashflow/domain/index.ts";
import { cushionSpending } from "../src/modules/goals/domain/index.ts";

/**
 * BUD-08@poc FR 8, FR 9 with BUD-02@poc FR 12: «Грошовий потік», the budget and «Подушка безпеки» count spending by
 * one rule (owner decision 2026-12-27). The same cases go through the three real computations. Synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");

const tree = [
  { id: "food", kind: "expense", state: "active", mergedInto: null },
  { id: "salary", kind: "income", state: "active", mergedInto: null },
  { id: "transfer", kind: "service", state: "active", mergedInto: null },
  { id: "old-food", kind: "expense", state: "retired", mergedInto: "food" },
  { id: "old-salary", kind: "income", state: "retired", mergedInto: "salary" },
  { id: "gone", kind: "expense", state: "retired", mergedInto: null },
] as const;
const categories = new Map(tree.map((c) => [c.id, c]));

interface Case {
  readonly name: string;
  readonly categoryId: string | null;
  readonly amount: string;
  readonly asIncome?: boolean;
  /** What the amount adds to spending and to income. */
  readonly spent: string;
  readonly income: string;
}

const cases: readonly Case[] = [
  { name: "an outflow without a category", categoryId: null, amount: "-500", spent: "500", income: "0" },
  { name: "an inflow without a category", categoryId: null, amount: "100", spent: "0", income: "0" },
  { name: "an expense", categoryId: "food", amount: "-500", spent: "500", income: "0" },
  { name: "a refund of an expense category", categoryId: "food", amount: "100", spent: "-100", income: "0" },
  { name: "an inflow of an income category", categoryId: "salary", amount: "900", spent: "0", income: "900" },
  {
    name: "an outflow of an income category",
    categoryId: "salary",
    amount: "-40",
    spent: "0",
    income: "-40",
  },
  { name: "«Переказ» out", categoryId: "transfer", amount: "-300", spent: "0", income: "0" },
  { name: "«Переказ» in", categoryId: "transfer", amount: "300", spent: "0", income: "0" },
  {
    name: "merged into an expense category",
    categoryId: "old-food",
    amount: "-70",
    spent: "70",
    income: "0",
  },
  {
    name: "merged into an income category",
    categoryId: "old-salary",
    amount: "70",
    spent: "0",
    income: "70",
  },
  { name: "an inflow of a removed category", categoryId: "gone", amount: "60", spent: "0", income: "0" },
  {
    name: "asIncome in an expense category",
    categoryId: "food",
    amount: "3",
    asIncome: true,
    spent: "0",
    income: "3",
  },
];

/** The three computations over the same amounts. */
function figures(list: readonly Case[]) {
  const amounts = list.map((c) => ({
    categoryId: c.categoryId,
    amount: eur(c.amount),
    ...(c.asIncome ? { asIncome: true } : {}),
  }));
  const [flow] = monthFigures(
    ["2026-09"],
    amounts.map((a) => ({ ...a, month: "2026-09" })),
    categories as ReadonlyMap<string, CashflowCategory>,
    "EUR",
  );
  const totals = categoryTotals(categories as unknown as ReadonlyMap<string, BudgetCategory>, amounts, "EUR");
  const sum = (tallies: ReadonlyMap<unknown, { amount: Money }>) =>
    [...tallies.values()].reduce((t, v) => t.plus(v.amount), eur("0"));
  return {
    flow: flow!,
    budgetSpent: sum(totals.spent),
    budgetIncome: sum(totals.income),
    cushion: cushionSpending(amounts, categories, "EUR"),
  };
}

describe("BUD-08@poc FR 9: one spending rule for «Грошовий потік», the budget and «Подушка безпеки»", () => {
  it.each(cases)("BUD-08@poc FR 9: $name", (c) => {
    // A 1 000 € expense beside the case: the cushion never goes below zero, so a refund needs spending to take from.
    const base: Case = { name: "base", categoryId: "food", amount: "-1000", spent: "1000", income: "0" };
    const r = figures([base, c]);
    const spent = eur("1000").plus(eur(c.spent)).toDecimalString();
    expect(r.flow.expenses.toDecimalString()).toBe(spent);
    expect(r.budgetSpent.toDecimalString()).toBe(spent);
    expect(r.cushion.toDecimalString()).toBe(spent);
    expect(r.flow.income.toDecimalString()).toBe(eur(c.income).toDecimalString());
    expect(r.budgetIncome.toDecimalString()).toBe(eur(c.income).toDecimalString());
  });

  it("BUD-08@poc FR 9: −500 € and +100 € without a category are 500 € of spending everywhere, and the hint counts 100 €", () => {
    const r = figures(cases.slice(0, 2));
    expect(r.flow.expenses.toDecimalString()).toBe("500");
    expect(r.budgetSpent.toDecimalString()).toBe("500");
    expect(r.cushion.toDecimalString()).toBe("500");
    expect(r.flow.income.isZero()).toBe(true);
    expect(r.flow.uncategorizedInflows.count).toBe(1);
    expect(r.flow.uncategorizedInflows.amount.toDecimalString()).toBe("100");
  });
});
