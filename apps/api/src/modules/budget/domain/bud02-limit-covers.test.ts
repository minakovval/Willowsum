import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { BudgetCategory } from "./budget.ts";
import { coverPayments, type ProposedLimit } from "./wizard.ts";

const eur = (amount: string) => Money.of(amount, "EUR");
const category = (state: BudgetCategory["state"]) =>
  ({ kind: "expense", state, mergedInto: null }) as BudgetCategory;
const categories = new Map([
  ["subs", category("active")],
  ["hidden", category("hidden")],
]);
const line = (average: string, limit: string | null): ProposedLimit => ({
  categoryId: "subs",
  average: eur(average),
  limit: limit === null ? null : eur(limit),
});
const limitOf = (lines: readonly ProposedLimit[]) => lines[0]?.limit?.toDecimalString() ?? null;
const pay = (amount: string, categoryId: string | null = "subs") => ({ categoryId, amount: eur(amount) });

describe("BUD-02@poc FR 3: coverPayments (owner decision 2027-01-01)", () => {
  it("BUD-02@poc FR 3: below the payments — their sum up to tens; a limit of nothing too", () => {
    expect(limitOf(coverPayments("EUR", [line("23.98", "20")], categories, [pay("23.98")]))).toBe("30");
    expect(limitOf(coverPayments("EUR", [line("1", null)], categories, [pay("0.01")]))).toBe("10");
    expect(limitOf(coverPayments("EUR", [line("30", "30")], categories, [pay("30.01")]))).toBe("40");
  });

  it("BUD-02@poc FR 3: not below them — the limit stays, by the average", () => {
    expect(limitOf(coverPayments("EUR", [line("30", "30")], categories, [pay("10"), pay("20")]))).toBe("30");
    expect(limitOf(coverPayments("EUR", [line("405", "400")], categories, [pay("23.98")]))).toBe("400");
  });

  it("BUD-02@poc FR 3: no line for a payment without a category or of a hidden or unknown one", () => {
    const payments = [pay("50", null), pay("50", "hidden"), pay("50", "gone")];
    expect(coverPayments("EUR", [], categories, payments)).toEqual([]);
  });
});
