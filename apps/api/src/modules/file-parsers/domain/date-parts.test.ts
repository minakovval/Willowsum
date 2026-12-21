import { describe, expect, it } from "vitest";
import { detectDateParts, partsDate } from "./date-parts.ts";

/** BUD-21@PoC FR 27, IMP-06@main-flows FR 1: the day, the month and the year in columns of their own — by headers, or by content alone. Synthetic cells. */
const days = [3, 14, 27, 5, 18, 22, 9, 30, 1, 16, 25, 12];
const months = [1, 1, 2, 3, 3, 4, 5, 6, 7, 8, 9, 10];
const rows = days.map((d, i) => [`n${i}`, String(d), String(months[i]), "2026", `${i * 17}.50`]);
const index = rows.map((_, i) => i);

describe("BUD-21@PoC FR 27: the date in three columns", () => {
  it("BUD-21@PoC FR 27: headers with the words «день», «місяць», «рік» in any order name the parts", () => {
    const flipped = rows.map((r) => [r[0]!, r[3]!, r[2]!, r[1]!, r[4]!]);
    expect(detectDateParts(flipped, index, ["id", "Рік", "Місяць", "День", "sum"])).toMatchObject({
      columns: [4, 3, 2],
      by: "header",
    });
    expect(detectDateParts(rows, index, ["id", "Day", "Month", "Year", "sum"])).toMatchObject({
      columns: [2, 3, 4],
      by: "header",
    });
    // The words say so but the cells are not those numbers: the header does not decide alone.
    expect(detectDateParts(flipped, index, ["id", "Day", "Month", "Year", "sum"])?.by).not.toBe("header");
  });

  it("IMP-06@main-flows FR 1: headers in no known word — three neighbouring columns of whole numbers that read as a calendar date in every row are the parts", () => {
    const parts = detectDateParts(rows, index, ["a", "b", "c", "d", "e"]);
    expect(parts).toMatchObject({ columns: [2, 3, 4], by: "content", rows: 12 });
  });

  it("IMP-06@main-flows FR 1: the year first (year, month, day) is read the same", () => {
    const flipped = rows.map((r) => [r[0]!, r[3]!, r[2]!, r[1]!, r[4]!]);
    expect(detectDateParts(flipped, index, [null, null, null, null, null])).toMatchObject({
      columns: [4, 3, 2],
      by: "content",
    });
  });

  it("IMP-06@main-flows FR 1: counters are no date — a column that never exceeds 12 is no day, and amounts with decimals are no part", () => {
    const small = rows.map((r) => [r[0]!, String(Number(r[1]) % 12 || 1), r[2]!, "2026", r[4]!]);
    expect(detectDateParts(small, index, [null, null, null, null, null])).toBeNull();
    expect(
      detectDateParts(
        rows.map((r) => [r[0]!, r[4]!, r[4]!, r[4]!]),
        index,
        [],
      ),
    ).toBeNull();
  });

  it("BUD-21@PoC FR 6: a column the user took out of the choice is no part", () => {
    expect(detectDateParts(rows, index, [], new Set([1, 2, 3, 5]))).toBeNull();
  });

  it("BUD-21@PoC FR 27: the parts read a calendar date — an impossible day is no date", () => {
    expect(partsDate("3", "1", "2026")).toBe("2026-01-03");
    expect(partsDate("31", "2", "2026")).toBeNull();
    expect(partsDate("3", "13", "2026")).toBeNull();
    expect(partsDate("3", "1", "26")).toBeNull();
  });
});
