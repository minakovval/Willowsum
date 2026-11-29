import { describe, expect, it } from "vitest";
import { matchRows, rowIdentity, type IdentityRow } from "./reparse.ts";

/**
 * IMP-07@PoC FR 8 (Рішення власника 2026-11-29): the same row in two readings of a file is told by its date, amount,
 * currency and description; its number in the file sets no identity. Pure; synthetic rows only.
 */
const row = (n: number, over: Partial<IdentityRow> = {}): IdentityRow => ({
  row: n,
  date: "2026-03-15",
  amount: "-60.00",
  currency: "EUR",
  description: "Кава «Синтетична»",
  ...over,
});

describe("IMP-07@PoC FR 8: the identity of a row across two readings", () => {
  it("IMP-07@PoC FR 8: the same date, amount, currency and description is the same row, whatever its number in the file", () => {
    const { pairs, added, removed } = matchRows(
      [row(2), row(3, { amount: "500.00" })],
      [row(7, { amount: "500.00" }), row(9)],
    );
    expect(pairs).toEqual([
      { before: 2, after: 9 },
      { before: 3, after: 7 },
    ]);
    expect(added).toEqual([]);
    expect(removed).toEqual([]);
  });

  it("IMP-07@PoC FR 8: an amount is compared as a number («-60.0» is «-60.00»); the description without case and extra spaces", () => {
    expect(rowIdentity(row(1, { amount: "-60.0", description: "  КАВА   «синтетична» " }))).toBe(
      rowIdentity(row(5)),
    );
  });

  it("IMP-07@PoC FR 8: another date, amount, currency or description is another row — removed from the old reading, added in the new", () => {
    for (const other of [
      { date: "2026-03-16" },
      { amount: "60.00" },
      { currency: "USD" },
      { description: "Кава інша" },
    ]) {
      const { pairs, added, removed } = matchRows([row(2)], [row(2, other)]);
      expect(pairs).toEqual([]);
      expect(removed).toEqual([2]);
      expect(added).toEqual([2]);
    }
  });

  it("IMP-07@PoC FR 8: rows of the same identity in one file pair by their order of occurrence — the first with the first; the extra one is added or removed", () => {
    const before = [row(2), row(4), row(6)];
    const after = [row(10), row(3)];
    // The new reading's rows are taken in the order of the file (3 before 10), whatever order they are given in.
    expect(matchRows(before, after)).toEqual({
      pairs: [
        { before: 2, after: 3 },
        { before: 4, after: 10 },
      ],
      added: [],
      removed: [6],
    });
    expect(matchRows([row(2)], [row(3), row(8)])).toEqual({
      pairs: [{ before: 2, after: 3 }],
      added: [8],
      removed: [],
    });
  });

  it("IMP-07@PoC FR 8: a row without a date, amount or currency still has an identity of its own (an unreadable amount compares as its text)", () => {
    const blank = row(2, { date: null, amount: null, currency: null, description: null });
    expect(
      matchRows([blank], [row(4, { date: null, amount: null, currency: null, description: null })]).pairs,
    ).toEqual([{ before: 2, after: 4 }]);
    expect(rowIdentity(row(1, { amount: "abc" }))).not.toBe(rowIdentity(row(1, { amount: null })));
  });
});
