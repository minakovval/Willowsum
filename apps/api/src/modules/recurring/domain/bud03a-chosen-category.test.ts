import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { chargesInMonth, trackPayment, type TrackInput } from "./index.ts";

/** BUD-03@poc AC14: which unpaid charges of former terms take the chosen category. */
const eur = (a: string) => Money.of(a, "EUR");
const TODAY = "2026-11-16";

/** The payment had no category through `until`, «c1» since; weekly from `anchorDate`. */
const charges = (
  until: string,
  anchorDate: string,
  type: "expense" | "income",
  marks: TrackInput["marks"],
) => {
  const input: TrackInput = {
    frequency: "week",
    anchorDate,
    endDate: null,
    createdOn: "2026-11-01",
    keptOn: null,
    type: "expense",
    base: eur("10"),
    variable: false,
    marks,
    candidates: [],
    from: "2025-09-13",
    today: TODAY,
    former: [
      {
        until,
        type,
        frequency: "week",
        expected: eur("10"),
        variable: false,
        anchorDate,
        endDate: null,
        categoryId: null,
        candidates: [],
      },
    ],
  };
  return chargesInMonth({ id: "p1", categoryId: "c1", ...input }, trackPayment(input), "2026-11", TODAY).map(
    (c) => [c.dueOn, c.type, c.status, c.categoryId],
  );
};

describe("BUD-03@poc AC14: the chosen category and the charges of former terms", () => {
  it("BUD-03@poc AC14: a charge still «Очікується» of before the choice takes the chosen category", () => {
    expect(charges("2026-11-15", "2026-11-14", "expense", new Map())).toContainEqual([
      "2026-11-14",
      "expense",
      "expected",
      "c1",
    ]);
  });

  it("BUD-03@poc AC14: a charge of the other type never takes the category", () => {
    expect(charges("2026-11-11", "2026-11-09", "income", new Map())).toContainEqual([
      "2026-11-09",
      "income",
      "overdue",
      null,
    ]);
  });

  it("BUD-03@poc AC14: a skipped charge stays as it was", () => {
    expect(
      charges(
        "2026-11-11",
        "2026-11-09",
        "expense",
        new Map([["2026-11-09", { kind: "skipped", markedOn: TODAY }]]),
      ),
    ).toContainEqual(["2026-11-09", "expense", "skipped", null]);
  });
});
