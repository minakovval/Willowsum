import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { BudgetCategory, PlanRates } from "../domain/index.ts";
import { checkLimits } from "./budget.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-05 (decision «1а» extended to budget limits): a category's limit in HRK
 * («Валюта категорії», BUD-02 FR 24) is set «today», so it is accepted only before 2023-01-01 — even though HRK still
 * converts to EUR at the fixed rate from that day. Synthetic.
 */
const groceries: BudgetCategory = {
  id: "groceries",
  groupId: "g-expense",
  kind: "expense",
  state: "active",
  mergedInto: null,
  essential: null,
};
const categories = new Map([[groceries.id, groceries]]);
const rate = (date: string): PlanRates =>
  new Map([["HRK", { currency: "HRK", rate: new Decimal("0.132722808415953281"), date, source: "FIXED" }]]);
const limit = (currency: string) => [{ categoryId: "groceries", amount: { amount: "300.00", currency } }];

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK budget limits", () => {
  it("ACC-06@accounts AC6: a HRK limit set on 2022-12-31 is accepted; set on 2023-01-01 and later it is refused as a currency without a rate", () => {
    expect(checkLimits(limit("HRK"), categories, "EUR", "2022-12-31", rate("2022-12-30"))).toEqual({
      limits: [{ categoryId: "groceries", amount: Money.of("300.00", "HRK") }],
      issues: [],
    });
    for (const today of ["2023-01-01", "2026-11-18"])
      expect(checkLimits(limit("HRK"), categories, "EUR", today, rate(today))).toEqual({
        limits: [],
        issues: [{ field: "limits.0.amount.currency", issue: "currency" }],
      });
    // A EUR limit and the removal of a HRK limit («прибрати ліміт») are not affected.
    expect(checkLimits(limit("EUR"), categories, "EUR", "2026-11-18").issues).toEqual([]);
    expect(
      checkLimits([{ categoryId: "groceries", amount: null }], categories, "EUR", "2026-11-18").issues,
    ).toEqual([]);
  });
});
