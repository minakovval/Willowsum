import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { change } from "./compare.ts";

/**
 * DS-01@PoC AC18, the part the server owns: the colour of a difference says «краще» or «гірше», not the direction
 * (DS-01 FR 26). The screen paints the tone it is given (apps/web/src/planning/compare/ds01-compare-diff.test.tsx).
 */
const eur = (amount: string) => Money.of(amount, "EUR");

describe("DS-01@PoC AC18: the difference column — less spending is green, income on plan is «—»", () => {
  it("DS-01@PoC AC18: «Продукти» 580 € against the average 620 € is «▼ 40 €» green; income 5 600 € against the plan 5 600 € is «без змін»", () => {
    // 40 ÷ 620 = 6,5 %: up to 10 % inclusive, the light green step `gain-soft` (FR 26).
    expect(change(eur("580"), eur("620"), "expense")).toEqual({
      amount: eur("-40"),
      percent: "6.5",
      direction: "down",
      tone: "gain-soft",
    });
    expect(change(eur("5600"), eur("5600"), "income")).toEqual({
      amount: eur("0"),
      percent: "0.0",
      direction: "none",
      tone: "none",
    });
  });
});
