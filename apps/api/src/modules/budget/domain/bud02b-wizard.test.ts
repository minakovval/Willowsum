import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  historyBases,
  historyMonths,
  historyPeriods,
  incomeIrregular,
  monthHistory,
  proposeFromSpending,
  roundToTen,
  scalePlan,
  shareFrom,
  startChoices,
  type BudgetCategory,
  type MonthHistory,
} from "./index.ts";

/** BUD-02@poc b) on the pure rules of the budget wizard: the start, the proportional period, the proposal. Synthetic data. */

const eur = (amount: string) => Money.of(amount, "EUR");
const uah = (amount: string) => Money.of(amount, "UAH");
const cat = (
  id: string,
  kind: BudgetCategory["kind"],
  extra: Partial<BudgetCategory> = {},
): BudgetCategory => ({
  id,
  groupId: `g-${kind}`,
  kind,
  state: "active",
  mergedInto: null,
  essential: kind === "expense" ? false : null,
  ...extra,
});
const categories = new Map(
  [
    cat("groceries", "expense"),
    cat("cafes", "expense"),
    cat("hidden", "expense", { state: "hidden" }),
    cat("old", "expense", { state: "retired", mergedInto: "cafes" }),
    cat("salary", "income"),
    cat("hidden-income", "income", { state: "hidden" }),
    cat("transfer", "service"),
  ].map((c) => [c.id, c]),
);

/** A month of history: the salary and spending by category, all in EUR. */
const month = (period: string, income: string, spent: Record<string, string> = {}): MonthHistory => ({
  period,
  categorized: true,
  income: eur(income),
  incomeByCategory: new Map(income === "0" ? [] : [["salary", eur(income)]]),
  spent: new Map(Object.entries(spent).map(([id, a]) => [id, eur(a)])),
});
const none = (period: string): MonthHistory => ({
  period,
  categorized: false,
  income: eur("0"),
  incomeByCategory: new Map(),
  spent: new Map(),
});

describe("BUD-02@poc: the start of the first period", () => {
  it("BUD-02@poc AC15: on 18 November — «З 1 листопада», «З наступного місяця (1 грудня)», «Пропорційно на 18–30 листопада (13/30)», none chosen", () => {
    const { midPeriod, choices } = startChoices("2026-11-18");
    expect(midPeriod).toBe(true);
    expect(choices).toEqual([
      {
        start: "period-start",
        firstPeriod: "2026-11",
        from: "2026-11-01",
        to: "2026-11-30",
        days: null,
        daysInPeriod: null,
      },
      {
        start: "next-period",
        firstPeriod: "2026-12",
        from: "2026-12-01",
        to: "2026-12-31",
        days: null,
        daysInPeriod: null,
      },
      {
        start: "proportional",
        firstPeriod: "2026-11",
        from: "2026-11-18",
        to: "2026-11-30",
        days: 13,
        daysInPeriod: 30,
      },
    ]);
    // No period type and no default: a choice has no «selected» or «type» field.
    for (const c of choices)
      expect(Object.keys(c).sort()).toEqual(["days", "daysInPeriod", "firstPeriod", "from", "start", "to"]);
  });

  it("BUD-02@poc FR 5: on the 1st of a month the first period is the current one — no mid-period block (FLW-34@poc FR 5)", () => {
    expect(startChoices("2026-12-01")).toEqual({
      midPeriod: false,
      choices: [
        {
          start: "period-start",
          firstPeriod: "2026-12",
          from: "2026-12-01",
          to: "2026-12-31",
          days: null,
          daysInPeriod: null,
        },
      ],
    });
  });

  it("BUD-02@poc FR 14: the share is the days left, today included, of the days in the period — February too", () => {
    expect(shareFrom("2026-11-18")).toEqual({
      from: "2026-11-18",
      to: "2026-11-30",
      days: 13,
      daysInPeriod: 30,
    });
    expect(shareFrom("2028-02-29")).toEqual({
      from: "2028-02-29",
      to: "2028-02-29",
      days: 1,
      daysInPeriod: 29,
    });
    expect(shareFrom("2026-12-31")).toMatchObject({ days: 1, daysInPeriod: 31 });
  });

  it("BUD-02@poc FR 14: a proportional first period multiplies the limits, the income plan and the planned savings by 13/30 (FLW-34@poc FR 5, AC3)", () => {
    const scaled = scalePlan(
      {
        incomePlan: eur("3000"),
        plannedSavings: eur("300"),
        limits: [
          { categoryId: "groceries", amount: eur("600"), mandatory: true },
          { categoryId: "cafes", amount: eur("250"), mandatory: false },
        ],
      },
      shareFrom("2026-11-18"),
    );
    expect(scaled.incomePlan).toEqual(eur("1300"));
    expect(scaled.plannedSavings).toEqual(eur("130"));
    expect(scaled.limits).toEqual([
      { categoryId: "groceries", amount: eur("260"), mandatory: true },
      // 250 × 13 / 30 = 108.333… → 108.33 (to minor units; lead decision).
      { categoryId: "cafes", amount: eur("108.33"), mandatory: false },
    ]);
    // 100 × 13 / 30 = 43.333…; 5 × 1 / 30 = 0.1666… → 0.17 (an exact half would go to the even cent).
    expect(
      scalePlan({ incomePlan: eur("5"), plannedSavings: eur("0"), limits: [] }, shareFrom("2026-11-30"))
        .incomePlan,
    ).toEqual(eur("0.17"));
  });
});

describe("BUD-02@poc: «Створити за моїми витратами»", () => {
  it("BUD-02@poc FR 3: a limit is rounded to tens, an exact half to the even ten (405 → 400, 415 → 420) — in any reporting currency (UAH to 10 грн) (FLW-34@poc FR 4, AC1)", () => {
    expect(roundToTen(new Decimal("405"), "EUR")).toEqual(eur("400"));
    expect(roundToTen(new Decimal("415"), "EUR")).toEqual(eur("420"));
    expect(roundToTen(new Decimal("405.01"), "EUR")).toEqual(eur("410"));
    expect(roundToTen(new Decimal("374.99"), "EUR")).toEqual(eur("370"));
    expect(roundToTen(new Decimal("375"), "EUR")).toEqual(eur("380"));
    expect(roundToTen(new Decimal("365"), "EUR")).toEqual(eur("360"));
    expect(roundToTen(new Decimal("4.99"), "EUR")).toEqual(eur("0"));
    expect(roundToTen(new Decimal("1234.5"), "UAH")).toEqual(uah("1230"));
    expect(roundToTen(new Decimal("1235"), "UAH")).toEqual(uah("1240"));
  });

  it("BUD-02@poc AC1: limits = the 3-month average by category rounded to 10 €, the income category's plan = its average income rounded to 10 €, the income plan = their sum", () => {
    const p = proposeFromSpending("EUR", [
      month("2026-10", "3000", { groceries: "610", cafes: "300.10" }),
      month("2026-09", "3100", { groceries: "580", cafes: "250" }),
      month("2026-08", "2950", { groceries: "596", cafes: "190" }),
      none("2026-07"),
      none("2026-06"),
      none("2026-05"),
    ]);
    expect(p).toMatchObject({ available: true, historyMonths: 3, incomeIrregular: false });
    // (3000 + 3100 + 2950) / 3 = 3016.666… → 3020, the hint 3016.67.
    expect(p.incomes).toEqual([
      { categoryId: "salary", average: eur("3016.67"), plan: eur("3020"), irregular: false },
    ]);
    expect(p.incomePlan).toEqual(eur("3020"));
    expect(p.limits).toEqual([
      // (610 + 580 + 596) / 3 = 595.33 → 600.
      { categoryId: "groceries", average: eur("595.33"), limit: eur("600") },
      // (300.10 + 250 + 190) / 3 = 246.70 → 250.
      { categoryId: "cafes", average: eur("246.7"), limit: eur("250") },
    ]);
  });

  it("BUD-02@poc FR 3: only the last 3 full months count; an average under 5 € proposes no limit (lead decision)", () => {
    const p = proposeFromSpending("EUR", [
      month("2026-10", "100", { groceries: "10", cafes: "3" }),
      month("2026-09", "100", { groceries: "20" }),
      month("2026-08", "100", { groceries: "30" }),
      month("2026-07", "100", { groceries: "9000" }),
      none("2026-06"),
      none("2026-05"),
    ]);
    expect(p.historyMonths).toBe(4);
    expect(p.limits).toEqual([
      { categoryId: "groceries", average: eur("20"), limit: eur("20") },
      { categoryId: "cafes", average: eur("1"), limit: null },
    ]);
  });

  it("BUD-02@poc FR 2: «Створити за моїми витратами» needs 3 full months of categorized transactions without a gap", () => {
    const two = [
      month("2026-10", "1"),
      month("2026-09", "1"),
      none("2026-08"),
      month("2026-07", "1"),
      none("2026-06"),
      none("2026-05"),
    ];
    expect(historyMonths(two)).toBe(2);
    expect(proposeFromSpending("EUR", two)).toEqual({
      available: false,
      historyMonths: 2,
      incomePlan: null,
      incomeIrregular: false,
      incomes: [],
      limits: [],
    });
  });

  it("BUD-02@poc EC2: without history only «Почати з нуля» — no proposal", () => {
    const p = proposeFromSpending("EUR", historyPeriods("2026-11-18").map(none));
    expect(p).toMatchObject({ available: false, historyMonths: 0, incomePlan: null, limits: [] });
  });

  it("BUD-02@poc EC1: an irregular income (2 of 6 months off the 6-month average by more than 30 %) plans the lowest month", () => {
    // Average 2000; 1300 and 2700 are 35 % off; the plan is the lowest month, 1300.
    const irregular = ["2000", "1300", "2000", "2700", "2000", "2000"].map((i, n) =>
      month(`2026-${String(10 - n).padStart(2, "0")}`, i),
    );
    expect(incomeIrregular(irregular, "salary")).toBe(true);
    expect(proposeFromSpending("EUR", irregular)).toMatchObject({
      incomeIrregular: true,
      incomePlan: eur("1300"),
    });
    // One month off is regular: the 3-month average, (2000 + 1300 + 2000) / 3 = 1766.67 → 1770.
    const regular = ["2000", "1300", "2000", "2000", "2000", "2000"].map((i, n) =>
      month(`2026-${String(10 - n).padStart(2, "0")}`, i),
    );
    expect(proposeFromSpending("EUR", regular)).toMatchObject({
      incomeIrregular: false,
      incomePlan: eur("1770"),
    });
    // Exactly 30 % off is not «more than 30 %».
    const edge = ["2000", "1400", "2000", "2600", "2000", "2000"].map((i, n) =>
      month(`2026-${String(10 - n).padStart(2, "0")}`, i),
    );
    expect(incomeIrregular(edge, "salary")).toBe(false);
  });

  it("BUD-02@poc EC1: with fewer than 6 months of history the income counts as regular (lead decision)", () => {
    const five = [
      month("2026-10", "3000"),
      month("2026-09", "100"),
      month("2026-08", "3000"),
      month("2026-07", "9000"),
      month("2026-06", "3000"),
      none("2026-05"),
    ];
    expect(incomeIrregular(five, "salary")).toBe(false);
    // 6100 / 3 = 2033.33 → 2030.
    expect(proposeFromSpending("EUR", five).incomePlan).toEqual(eur("2030"));
  });

  it("BUD-02@poc FR 3: a month counts like a period — merged categories in their target, hidden and service ones and income out", () => {
    const m = monthHistory("2026-10", "EUR", categories, [
      { categoryId: "groceries", amount: eur("-100") },
      { categoryId: "groceries", amount: eur("20") },
      { categoryId: "old", amount: eur("-30") },
      { categoryId: "hidden", amount: eur("-40") },
      { categoryId: "transfer", amount: eur("-500") },
      { categoryId: null, amount: eur("-15") },
      { categoryId: "salary", amount: eur("2500") },
      // A hidden income category gets no line of «План доходу»: the wizard would propose a plan POST refuses (hidden).
      { categoryId: "hidden-income", amount: eur("300") },
    ]);
    expect(m.categorized).toBe(true);
    // The month's income counts it, as a period does; its line by category does not.
    expect(m.income).toEqual(eur("2800"));
    expect([...m.incomeByCategory]).toEqual([["salary", eur("2500")]]);
    expect([...m.spent]).toEqual([
      ["groceries", eur("80")],
      ["cafes", eur("30")],
    ]);
    expect(
      monthHistory("2026-10", "EUR", categories, [{ categoryId: null, amount: eur("-15") }]).categorized,
    ).toBe(false);
  });
});

describe("BUD-02@poc FR 2: the bases the proposal can be built from", () => {
  /** Newest first from 2026-10: "c" — categorized, "u" — 2 operations without a category, "." — none. */
  const activity = (pattern: string) =>
    historyPeriods("2026-11-18", "2023-01").map((period, i) => ({
      period,
      categorized: pattern[i] === "c",
      operations: pattern[i] === "c" || pattern[i] === "u" ? 2 : 0,
      uncategorized: pattern[i] === "u" ? 2 : 0,
    }));

  it("BUD-02@poc AC30: every 3 categorized months in a row, the newest first; a year boundary is no gap", () => {
    expect(historyBases(activity("cc.......ccccc"), true)).toEqual({
      periods: [
        { from: "2025-11", to: "2026-01" },
        { from: "2025-10", to: "2025-12" },
        { from: "2025-09", to: "2025-11" },
      ],
      dataTo: "2026-10",
      unavailable: null,
    });
  });

  it("BUD-02@poc FR 2: a base ends at most 24 months back from the newest month with operations", () => {
    const at = (gap: number) => historyBases(activity(`c${".".repeat(gap)}ccc`), true).periods.length;
    expect([at(22), at(23)]).toEqual([1, 0]);
  });

  it("BUD-02@poc AC31: why there is none — no operations, no categories, too few months in a row", () => {
    expect(historyBases(activity(""), false).unavailable).toEqual({ reason: "no-transactions", count: 0 });
    expect(historyBases(activity(""), true).unavailable).toEqual({ reason: "too-few-months", count: 0 });
    expect(historyBases(activity("uucu"), true).unavailable).toEqual({ reason: "uncategorized", count: 6 });
    expect(historyBases(activity("uu.cc"), true).unavailable).toEqual({ reason: "too-few-months", count: 2 });
  });

  it("BUD-02@poc FR 2: «too few months» counts the months with categorized operations; with none categorized the reason is the operations without a category", () => {
    expect(historyBases(activity("cu.u"), true).unavailable).toEqual({ reason: "too-few-months", count: 1 });
    expect(historyBases(activity("uc.cc"), true).unavailable).toEqual({ reason: "too-few-months", count: 2 });
    expect(historyBases(activity("uu"), true).unavailable).toEqual({ reason: "uncategorized", count: 4 });
  });
});
