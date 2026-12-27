import { describe, expect, it } from "vitest";
import { flowOf, resolveMergedCategory, type FlowCategory } from "./flow.ts";
import { Money } from "./money.ts";

const eur = (a: string) => Money.of(a, "EUR");
const categories = new Map<string, FlowCategory>([
  ["food", { kind: "expense", state: "active", mergedInto: null }],
  ["salary", { kind: "income", state: "hidden", mergedInto: null }],
  ["transfer", { kind: "service", state: "active", mergedInto: null }],
  ["old", { kind: "expense", state: "retired", mergedInto: "older" }],
  ["older", { kind: "expense", state: "retired", mergedInto: "food" }],
  ["loop", { kind: "expense", state: "retired", mergedInto: "loop" }],
]);
const of = (id: string | null, amount: string, asIncome?: boolean) =>
  flowOf(categories, id, eur(amount), asIncome).flow;

describe("BUD-08@poc FR 9: what a signed amount is", () => {
  it("BUD-08@poc FR 9: without a category an outflow is spending, an inflow and a zero are nothing", () => {
    expect([of(null, "-1"), of(null, "1"), of(null, "0"), of("unknown", "1")]).toEqual([
      "spending",
      "none",
      "none",
      "none",
    ]);
  });

  it("BUD-08@poc FR 8: the kind of the category decides; service is nothing, asIncome is income", () => {
    expect(of("food", "5")).toBe("spending");
    expect(of("salary", "-5")).toBe("income");
    expect(of("transfer", "-5", true)).toBe("none");
    expect(of("food", "5", true)).toBe("income");
  });

  it("BUD-08@poc FR 8: a merged category counts in the one it went to; a loop ends as none", () => {
    expect(resolveMergedCategory(categories, "old")).toBe(categories.get("food"));
    expect(resolveMergedCategory(categories, "loop")).toBeNull();
    expect(resolveMergedCategory(categories, null)).toBeNull();
  });
});
