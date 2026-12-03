import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  periodFigures,
  spendable,
  type BudgetCategory,
  type PeriodObligations,
  type PeriodPlan,
  type SpendableInput,
} from "./index.ts";

/**
 * JRN-05@PoC FR 2 (the second moment): a «bad» month does not punish — a limit acts only in its own month; nothing
 * of an overspent month moves into the next one (no carry-over in PoC; it is PoC v2). Synthetic data; the wording
 * half of the item is in packages/i18n/src/jrn05-neutral-texts.test.ts.
 */
const eur = (amount: string) => Money.of(amount, "EUR");
const zero = eur("0");
const cafes: BudgetCategory = {
  id: "cafes",
  groupId: "g-expense",
  kind: "expense",
  state: "active",
  mergedInto: null,
  essential: false,
};
const categories = new Map([[cafes.id, cafes]]);
const plan: PeriodPlan = {
  incomePlan: eur("3000"),
  plannedSavings: zero,
  limits: [{ categoryId: "cafes", amount: eur("300"), mandatory: false }],
};
const noObligations: PeriodObligations = { recurring: [], debtMinimums: [] };
const input = (period: string, today: string, spent: string): SpendableInput => ({
  today,
  period,
  incomePlan: eur("3000"),
  incomeActual: eur("3000"),
  incomeExpected: zero,
  lines: periodFigures(plan, categories, [
    { categoryId: "cafes", amount: eur(spent === "0" ? "0" : `-${spent}`) },
  ]).lines,
  outsidePlan: zero,
  obligations: noObligations,
  goalContributions: zero,
  plannedExpenses: zero,
  plannedSavings: zero,
});

describe("JRN-05@PoC: a «bad» month does not punish", () => {
  it("JRN-05@PoC FR 2: the limit of an overspent month is overspent only there — the next month starts with its full limit", () => {
    const october = periodFigures(plan, categories, [{ categoryId: "cafes", amount: eur("-450") }]);
    expect(october.lines[0]?.remaining).toEqual(eur("-150"));
    const november = periodFigures(plan, categories, [{ categoryId: "cafes", amount: eur("-20") }]);
    expect(november.lines[0]?.remaining).toEqual(eur("280"));
    expect(november.totals.limits).toEqual(eur("300"));
  });

  it("JRN-05@PoC FR 2: «Можна витратити» of the next month does not depend on the overspend of the previous one", () => {
    const bad = spendable(input("2026-10", "2026-10-20", "450"));
    expect(bad.overspend?.amount).toEqual(eur("150"));
    const fresh = spendable(input("2026-11", "2026-11-01", "0"));
    expect(fresh.overspend).toBeNull();
    expect(fresh.amount).toEqual(eur("3000"));
    expect(fresh.daily.toDecimalString()).toBe("100");
    // Nothing in the input carries a previous month's rest or debt in PoC.
    expect(
      Object.keys(input("2026-11", "2026-11-01", "0")).filter((k) => /carry|previous|rollover/i.test(k)),
    ).toEqual([]);
  });

  it("JRN-05@PoC FR 2: an overspent month shows a plain overspend sum and a zero daily limit, not a negative one", () => {
    const bad = spendable(input("2026-10", "2026-10-20", "450"));
    expect(bad.daily).toEqual(zero);
    expect(bad.overspend).not.toBeNull();
  });
});
