import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  choiceNotOffered,
  MERGE_MOVED_EVENTS,
  MERGE_UNMOVABLE_EVENTS,
  mergePlan,
  openingChoicesFor,
  openingsByChoice,
  otherEntriesRefusal,
  type MergeSide,
} from "./index.ts";

/** FIN-12@poc FR 12 on the pure rules of «Об'єднати з іншим рахунком». */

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

describe("FIN-12@poc FR 12: which opening balance stays after a merge", () => {
  it("FIN-12@poc FR 12: different openings without a choice — refused, nothing is merged", () => {
    expect(mergePlan(manual, imported, null)).toEqual({ kind: "opening-choice-required" });
  });

  it("FIN-12@poc AC20: 1 000,00 € by hand and 1 200,00 € imported — 1 000, 1 200 or 2 200 by the choice", () => {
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

  it("FIN-12@PoC AC20: every offered choice comes with the very openings its merge records — negative, zero, several currencies, other dates", () => {
    const usd = (amount: string) => Money.of(amount, "USD");
    const pairs: [MergeSide, MergeSide][] = [
      [manual, imported],
      [imported, manual],
      [manual, side({ id: "z", currencies: [{ currency: "EUR", opening: eur("0"), date: "2026-01-01" }] })],
      [
        side({ id: "k", currencies: [{ currency: "EUR", opening: eur("-200.50"), date: "2026-01-01" }] }),
        side({ id: "m", currencies: [{ currency: "EUR", opening: eur("200.50"), date: "2026-02-01" }] }),
      ],
      [
        side({
          id: "w1",
          currencies: [
            { currency: "EUR", opening: eur("0.1"), date: "2026-01-01" },
            { currency: "USD", opening: usd("7"), date: "2026-01-01" },
            { currency: "UAH", opening: Money.of("9", "UAH"), date: "2026-01-01" },
          ],
        }),
        side({
          id: "w2",
          source: "import",
          currencies: [
            { currency: "USD", opening: usd("7"), date: "2026-01-01" },
            { currency: "EUR", opening: eur("0.2"), date: "2026-01-01" },
          ],
        }),
      ],
    ];
    for (const [kept, merged] of pairs) {
      const offered = openingsByChoice(kept, merged);
      expect(offered.map((o) => o.choice)).toEqual(openingChoicesFor(kept, merged));
      for (const { choice, openings } of offered)
        expect(mergePlan(kept, merged, choice)).toEqual({ kind: "plan", openings });
    }
    const shown = (i: number) =>
      openingsByChoice(...pairs[i]!).map((o) =>
        o.openings.map((x) => `${x.opening.toDecimalString()} ${x.currency}`),
      );
    expect(shown(2)).toEqual([["1000 EUR"], ["0 EUR"], ["1000 EUR"]]);
    expect(shown(3)).toEqual([["-200.5 EUR"], ["200.5 EUR"], ["0 EUR"]]);
    // «Сума» adds the currency whose openings are equal too; a currency only the kept account has does not change.
    expect(shown(4)).toEqual([
      ["0.1 EUR", "7 USD"],
      ["0.2 EUR", "7 USD"],
      ["0.3 EUR", "14 USD"],
    ]);
  });

  it("FIN-12@poc FR 12: equal openings need no choice; the date is the earlier one", () => {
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

  it("FIN-12@poc FR 12: only one kind — a loan is not merged with a credit card", () => {
    const loan = side({ id: "l", kind: "loan" });
    const card = side({ id: "k", kind: "credit-card" });
    expect(mergePlan(loan, card, "sum")).toEqual({
      kind: "invalid",
      field: "mergeAccountId",
      issue: "kind_mismatch",
    });
  });

  it("FIN-12@poc FR 12: the same account, a closed one, a currency the kept one lacks — refused", () => {
    expect(mergePlan(manual, manual, null)).toMatchObject({ issue: "same_account" });
    expect(mergePlan(manual, side({ id: "z", status: "closed" }), null)).toMatchObject({ issue: "closed" });
    const usd = side({
      id: "u",
      currencies: [{ currency: "USD", opening: Money.of("5", "USD"), date: "2026-01-01" }],
    });
    expect(mergePlan(manual, usd, null)).toMatchObject({ issue: "currency_missing" });
  });

  it("FIN-12@poc FR 12: two manual accounts with different openings — the kept one's, the merged one's or the sum", () => {
    const other = side({
      id: "m2",
      currencies: [{ currency: "EUR", opening: eur("5"), date: "2026-01-01" }],
    });
    const opening = (choice: "kept" | "merged" | "sum") => {
      const plan = mergePlan(manual, other, choice);
      if (plan.kind !== "plan") throw new Error(plan.kind);
      return plan.openings[0]!.opening.toDecimalString();
    };
    expect([opening("kept"), opening("merged"), opening("sum")]).toEqual(["1000", "5", "1005"]);
    expect(mergePlan(manual, other, null)).toEqual({ kind: "opening-choice-required" });
    // Two imported ones the same way; «manual» or «import» names neither of them.
    const i1 = side({ id: "i1", source: "import" });
    const i2 = side({ id: "i2", source: "import", currencies: other.currencies });
    const merged = mergePlan(i1, i2, "merged");
    expect(merged.kind === "plan" && merged.openings[0]!.opening.toDecimalString()).toBe("5");
    expect(mergePlan(manual, other, "manual")).toEqual({
      kind: "invalid",
      field: "openingBalance",
      issue: "not_offered",
    });
  });

  it("FIN-12@poc FR 12: the choices offered — by source for a mixed pair, by role for one source; the first is the default", () => {
    expect(openingChoicesFor({ source: "manual" }, { source: "import" })).toEqual([
      "manual",
      "import",
      "sum",
    ]);
    expect(openingChoicesFor({ source: "import" }, { source: "manual" })).toEqual([
      "manual",
      "import",
      "sum",
    ]);
    expect(openingChoicesFor({ source: "manual" }, { source: "manual" })).toEqual(["kept", "merged", "sum"]);
    expect(openingChoicesFor({ source: "import" }, { source: "import" })).toEqual(["kept", "merged", "sum"]);
    expect(choiceNotOffered({ source: "import" }, { source: "import" }, "import", true)).toMatchObject({
      issue: "not_offered",
    });
    expect(choiceNotOffered({ source: "manual" }, { source: "import" }, "manual", true)).toBeNull();
    expect(choiceNotOffered({ source: "manual" }, { source: "manual" }, "manual", false)).toBeNull();
    // «kept» and «merged» work for a mixed pair too.
    const plan = mergePlan(manual, imported, "merged");
    expect(plan.kind === "plan" && plan.openings[0]!.opening.toDecimalString()).toBe("1200");
  });

  it("FIN-12@poc FR 12: transfers move; only entries the merge cannot move refuse it (other_entries)", () => {
    expect(MERGE_MOVED_EVENTS).toEqual(
      expect.arrayContaining([
        "transfer",
        "fx-transfer",
        "transaction",
        "opening-balance",
        "balance-adjustment",
      ]),
    );
    expect(MERGE_UNMOVABLE_EVENTS.some((e) => (MERGE_MOVED_EVENTS as readonly string[]).includes(e))).toBe(
      false,
    );
    expect(otherEntriesRefusal(true)).toEqual({
      kind: "invalid",
      field: "mergeAccountId",
      issue: "other_entries",
    });
    expect(otherEntriesRefusal(false)).toBeNull();
  });
});
