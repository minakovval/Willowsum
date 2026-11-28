import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { mergePlan, type MergeSide } from "./index.ts";

/** FIN-12@PoC FR 12 on the pure rules of «Об'єднати з іншим рахунком». */

const eur = (amount: string) => Money.of(amount, "EUR");
const side = (over: Partial<MergeSide> & Pick<MergeSide, "id">): MergeSide => ({
  kind: "current",
  source: "manual",
  status: "active",
  currencies: [{ currency: "EUR", opening: eur("1000"), date: "2026-01-01" }],
  ...over,
});
const manual = side({ id: "a" });
const imported = side({
  id: "b",
  source: "import",
  currencies: [{ currency: "EUR", opening: eur("1200"), date: "2025-12-01" }],
});

describe("FIN-12@PoC FR 12: which opening balance stays after a merge", () => {
  it("FIN-12@PoC FR 12: different openings without a choice — refused, nothing is merged", () => {
    expect(mergePlan(manual, imported, null)).toEqual({ kind: "opening-choice-required" });
  });

  it("FIN-12@PoC FR 12: 1 000,00 € by hand and 1 200,00 € imported — 1 000, 1 200 or 2 200 by the choice", () => {
    const opening = (choice: "manual" | "import" | "sum") => {
      const plan = mergePlan(manual, imported, choice);
      if (plan.kind !== "plan") throw new Error(plan.kind);
      return plan.openings[0]!.opening.toDecimalString();
    };
    expect([opening("manual"), opening("import"), opening("sum")]).toEqual(["1000", "1200", "2200"]);
    // Whichever account is kept: the choice names the account by how it was created.
    const kept = mergePlan(imported, manual, "manual");
    expect(kept.kind === "plan" && kept.openings[0]!.opening.toDecimalString()).toBe("1000");
  });

  it("FIN-12@PoC FR 12: equal openings need no choice; the date is the earlier one", () => {
    const same = side({
      id: "c",
      source: "import",
      currencies: [{ ...manual.currencies[0]!, date: "2025-06-01" }],
    });
    expect(mergePlan(manual, same, null)).toEqual({
      kind: "plan",
      openings: [{ currency: "EUR", opening: eur("1000"), date: "2025-06-01" }],
    });
  });

  it("FIN-12@PoC FR 12: only one kind — a loan is not merged with a credit card", () => {
    const loan = side({ id: "l", kind: "loan" });
    const card = side({ id: "k", kind: "credit-card" });
    expect(mergePlan(loan, card, "sum")).toEqual({
      kind: "invalid",
      field: "mergeAccountId",
      issue: "kind_mismatch",
    });
  });

  it("FIN-12@PoC FR 12: the same account, a closed one, a currency the kept one lacks — refused", () => {
    expect(mergePlan(manual, manual, null)).toMatchObject({ issue: "same_account" });
    expect(mergePlan(manual, side({ id: "z", status: "closed" }), null)).toMatchObject({ issue: "closed" });
    const usd = side({
      id: "u",
      currencies: [{ currency: "USD", opening: Money.of("5", "USD"), date: "2026-01-01" }],
    });
    expect(mergePlan(manual, usd, null)).toMatchObject({ issue: "currency_missing" });
  });

  it("FIN-12@PoC FR 12: two manual accounts with different openings — «manual» names neither, «sum» works", () => {
    const other = side({
      id: "m2",
      currencies: [{ currency: "EUR", opening: eur("5"), date: "2026-01-01" }],
    });
    expect(mergePlan(manual, other, "manual")).toEqual({
      kind: "invalid",
      field: "openingBalance",
      issue: "same_source",
    });
    expect(mergePlan(manual, other, "sum")).toMatchObject({ kind: "plan" });
  });
});
