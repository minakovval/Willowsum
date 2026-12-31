import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { breakPairs, type BreakInput } from "./breaks.ts";

const d = (v: string) => new Decimal(v);

/** Rows in time order: record, amount, the balance the file prints after it. */
function input(rows: readonly (readonly [number, string | null, string | null])[], over = {}): BreakInput {
  const by = new Map(rows.map((r) => [r[0], r]));
  return {
    operations: rows.map(([record, amount]) => ({
      record,
      date: `2026-11-${String(10 + record).padStart(2, "0")}`,
      amount: amount === null ? null : d(amount),
    })),
    balanceOf: (record) => {
      const value = by.get(record)![2];
      return value === null ? null : d(value);
    },
    textOf: (record) => `Synthetic ${record}`,
    rowOf: (record) => record,
    means: "money",
    ...over,
  };
}

const ONE = [
  [1, "-10", "90"],
  [2, "-5", "85"],
  [3, "-20", "72"],
  [4, "-1", "71"],
] as const;

describe("IMP-17: the places where the balances of the rows do not add up", () => {
  it("IMP-17@engine AC3: one break gives the two neighbouring rows, the balance expected and the difference", () => {
    expect(breakPairs(input(ONE))).toEqual({
      count: 1,
      pairs: [
        {
          before: { record: 2, date: "2026-11-12", text: "Synthetic 2", amount: "-5", balance: "85" },
          after: { record: 3, date: "2026-11-13", text: "Synthetic 3", amount: "-20", balance: "72" },
          expected: "65",
          difference: "7",
        },
      ],
    });
  });

  it("IMP-17@engine AC4: every break is counted, the pairs are kept up to the limit", () => {
    const rows = Array.from(
      { length: 400 },
      (_, i) => [i + 1, "1", String(i + 1 + Math.floor(i / 4))] as const,
    );
    const got = breakPairs(input(rows));
    expect(got.count).toBe(99);
    expect(got.pairs).toHaveLength(50);
  });

  it("IMP-17@engine AC5: of a file written newest first the next operation is the later one", () => {
    // The file's rows run the other way: record 1 is the newest.
    const newest = [...ONE].map(([r, a, b]) => [5 - r, a, b] as const);
    const got = breakPairs(input(newest));
    expect(got.pairs.map((p) => [p.before.record, p.after.record, p.expected])).toEqual([[3, 2, "65"]]);
  });

  it("IMP-17@engine AC3: of a debt the amount is taken from the balance, and an unproven meaning is told by the links", () => {
    const debt = ONE.map(([r, a, b]) => [r, String(-Number(a)), b] as const);
    expect(breakPairs(input(debt, { means: "debt" })).count).toBe(1);
    expect(breakPairs(input(debt, { means: null })).count).toBe(1);
  });

  it("IMP-17@engine AC6: no pair is guessed", () => {
    const none = { count: 0, pairs: [] };
    // Half of the links off: the balances are not of these amounts.
    expect(breakPairs(input(ONE.slice(1, 3)))).toEqual(none);
    // Rows that are not beside each other in the file: a row between them was not read.
    expect(breakPairs(input(ONE, { rowOf: (r: number) => (r >= 3 ? r + 1 : r) }))).toEqual(none);
    // An unknown amount or balance says nothing about its link.
    expect(breakPairs(input([ONE[0], ONE[1], [3, null, "72"], ONE[3]]))).toEqual(none);
    expect(breakPairs(input([ONE[0], [2, "-5", null], ONE[2], ONE[3]]))).toEqual(none);
  });
});
