// Security review of #2686: no row of a skipped summary sheet vanishes because its sum looks like a date or is unread.
import { describe, expect, it } from "vitest";
import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, num, row, text } from "../../domain/engine/excel/testing.ts";
import { summaryRows } from "../../domain/engine/table/summary.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const at = (r: number, c: number) => `${"ABCD"[c]}${r + 1}`;
const operations = [
  row(1, ["Date", "Description", "Amount", "Balance"].map((name, c) => text(at(0, c), name)).join("")),
  ...[-10, -5, 100, -20, -7, -3, 40, -8].map((amount, i) =>
    row(
      i + 2,
      text(at(i + 1, 0), `${13 + i}.05.2026`) +
        text(at(i + 1, 1), `Shop ${i}`) +
        num(at(i + 1, 2), String(amount)) +
        num(at(i + 1, 3), String([990, 985, 1085, 1065, 1058, 1055, 1095, 1087][i])),
    ),
  ),
].join("");
/** The operations take the records 0 to 8; every cell of the second sheet is text. */
const read = (lines: readonly (readonly string[])[], more = "") => {
  const rows = lines.map((cells, r) => row(r + 1, cells.map((cell, c) => text(at(r, c), cell)).join("")));
  rows.push(more);
  const sheets = [
    { name: "Operations", rows: operations },
    { name: "Summary", rows: rows.join("") },
  ];
  return readEngineFile(book({ sheets }), input, {}, zlibUnzip);
};
const SKIPPED = { name: "Summary", reason: "no-operations" };

describe("sums of a summary sheet that look like dates", () => {
  it.each([
    ["with one decimal", ["4.5", "1.5", "3.1"]],
    ["of eight digits", ["20260513", "20260514", "20260515"]],
  ])("ENG-07@engine FR 7: %s are told as unread rows", (_, [total, first, second]) => {
    const reading = read([
      ["Total expenses", total!],
      ["Shop", first!],
      ["Cafe", second!],
    ]);
    expect(reading.skippedSheets).toEqual([SKIPPED]);
    expect(reading.unplaced).toEqual([9, 10, 11]);
    expect(reading.review).toBe(true);
  });

  it("ENG-07@engine FR 7: one of them among other sums is told too", () => {
    const reading = read([
      ["Total expenses", "13,5"],
      ["Shop", "5.1"],
      ["Cafe", "8,4"],
    ]);
    expect(reading.unplaced).toEqual([9, 10, 11]);
  });
});

describe("a sheet that is not skipped in silence", () => {
  it.each([
    ["fractions", ["4/5", "1/5", "3/1"]],
    ["full dates for sums", ["13.05.26", "14.05.26", "15.05.26"]],
  ])("ENG-07@engine FR 7: %s keep the file in review", (_, [total, first, second]) => {
    const reading = read([
      ["Total expenses", total!],
      ["Shop", first!],
      ["Cafe", second!],
    ]);
    expect(reading.skippedSheets).not.toContainEqual(SKIPPED);
    expect(reading.review).toBe(true);
  });

  it.each([
    ["an error for its sum", ["13.05.2026", "Shop", "#REF!"]],
    ["a date and an unread sum", ["13.05.2026", "Shop", "?"]],
    ["a third cell", ["Shop", "?", "-9"]],
    ["a name and an error", ["Shop", "#N/A"]],
    ["a sum in other digits", ["13.05.2026", "Shop", "\u0669\u066b\u0665\u0660"]],
    ["a name and a sum in other digits", ["Shop", "\uff19\uff0e\uff15\uff10"]],
    ["a date without a year", ["13.05", "Shop", "9.5"]],
  ])("ENG-07@engine FR 7: a row with %s makes it no summary", (_, line) => {
    expect(summaryRows([["Total expenses", "-9"], line])).toBeNull();
  });

  it("ENG-07@engine FR 7: a formula without a stored value keeps the sheet a table", () => {
    const formula = row(4, `${text("A4", "Shop")}<c r="B4"><f>SUM(Amounts)</f></c>`);
    const lines = [
      ["Total expenses", "-13"],
      ["Cafe", "-4"],
      ["Food", "-9"],
    ];
    expect(read(lines).skippedSheets).toEqual([SKIPPED]);
    const reading = read(lines, formula);
    expect(reading.skippedSheets).not.toContainEqual(SKIPPED);
    expect(reading.review).toBe(true);
  });

  it("ENG-02@engine FR 7: a book of summaries only is asked about, not found empty", () => {
    const rows = [
      row(1, text("A1", "Total income") + num("B1", "140")),
      row(2, text("A2", "Total expenses") + num("B2", "-53")),
      row(3, text("A3", "Closing balance") + num("B3", "87")),
    ].join("");
    const reading = readEngineFile(book({ sheets: [{ name: "Summary", rows }] }), input, {}, zlibUnzip);
    expect(reading.refused).toBeNull();
    expect(reading.open).not.toEqual([]);
  });

  it("ENG-02@engine FR 7: a period of full dates still says nothing of operations", () => {
    const lines = [
      ["Period", "13.05.2026 - 20.05.2026"],
      ["From", "13.05.2026", "20.05.2026"],
      ["Total expenses", "-9"],
    ];
    expect(summaryRows(lines)).toEqual([2]);
  });
});
