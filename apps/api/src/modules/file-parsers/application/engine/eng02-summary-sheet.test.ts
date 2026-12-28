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

/** A sheet as rows of strings: what reads as a number is stored as one. */
const sheet = (name: string, lines: readonly (readonly string[])[]) => ({
  name,
  rows: lines
    .map((cells, r) =>
      row(
        r + 1,
        cells
          .map((value, c) => {
            const at = `${"ABCDE"[c]}${r + 1}`;
            return /^-?\d+(\.\d+)?$/.test(value) ? num(at, value) : text(at, value);
          })
          .join(""),
      ),
    )
    .join(""),
});
const operations = sheet("Operations", [
  ["Date", "Description", "Amount", "Balance"],
  ...["-10", "-5", "100", "-20", "-7", "-3", "40", "-8"].map((amount, i) => [
    `${13 + i}.05.2026`,
    `Shop ${i}`,
    amount,
    String([990, 985, 1085, 1065, 1058, 1055, 1095, 1087][i]),
  ]),
]);
const read = (...sheets: ReturnType<typeof sheet>[]) =>
  readEngineFile(book({ sheets }), input, {}, zlibUnzip);

const TOTALS = [
  ["Total income", "140.00"],
  ["Total expenses", "-53.00"],
];

describe("a summary sheet beside the operations", () => {
  it.each([
    ["totals and balances", [...TOTALS, ["Opening balance", "1000"], ["Closing balance", "1087"]]],
    [
      "a period and a small category table",
      [["Period", "13.05.2026 - 20.05.2026"], ...TOTALS, ["Category", "Amount"], ["Food", "-15"]],
    ],
    [
      "a statement date and a count",
      [["Statement date", "01.06.2026"], ...TOTALS, ["Number of operations", "8"]],
    ],
    [
      "Ukrainian labels",
      [
        ["Період з", "13.05.2026"],
        ["Вхідний залишок", "1000"],
        ["Витрати", "53"],
      ],
    ],
  ])("ENG-02@engine FR 7: %s are skipped with a reason and ask nothing", (_, lines) => {
    const reading = read(operations, sheet("Summary", lines));
    expect(reading.skippedSheets).toEqual([{ name: "Summary", reason: "no-operations" }]);
    expect(reading.open).toEqual([]);
    expect(reading.tables).toHaveLength(1);
    expect(reading.tables[0]!.operations).toHaveLength(8);
    // As without the sheet: its figures are told and prove nothing.
    expect(reading.status).toEqual(read(operations).status);
    // Its figures are not lost: they are told as rows of money nobody counted.
    expect(reading.unplaced.length).toBeGreaterThan(0);
    expect(reading.review).toBe(true);
  });

  it.each([
    ["a dated row among totals", [...TOTALS, ["21.05.2026", "Shop", "-9"]]],
    ["a date beside money", [...TOTALS, ["21.05.2026", "-9"]]],
    ["a date without a year", [...TOTALS, ["21 May", "-9"]]],
    ["a date inside the name", [...TOTALS, ["Shop 21.05", "-9"]]],
    [
      "a list that names no total",
      [
        ["Coffee", "-3"],
        ["Lunch", "-9"],
      ],
    ],
  ])("ENG-07@engine FR 7: a sheet with %s is not taken for a summary", (_, lines) => {
    const reading = read(operations, sheet("Summary", lines));
    expect(reading.skippedSheets).not.toContainEqual({ name: "Summary", reason: "no-operations" });
  });
});

it("ENG-02@engine FR 4, FR 7: days dated on rows of their own are no summary", () => {
  const days = sheet("June", [
    ["Date", "Description", "Amount"],
    ["", "Opening balance", "1000"],
    ["13.06.2026", "", ""],
    ["", "Shop", "-10"],
    ["", "Cafe", "-5"],
    ["14.06.2026", "", ""],
    ["", "Salary", "100"],
    ["", "Rent", "-20"],
    ["", "Closing balance", "1065"],
  ]);
  const reading = read(operations, days);
  expect(reading.skippedSheets).not.toContainEqual({ name: "June", reason: "no-operations" });
  const amount = reading.open.find((field) => field.field === "amount")!;
  const answered = readEngineFile(
    book({ sheets: [operations, days] }),
    input,
    amount.variants[0]!.answers,
    zlibUnzip,
  );
  expect(answered.tables.map((table) => table.operations.length)).toEqual([8, 4]);
});

describe("the numbers of a skipped sheet", () => {
  it.each([
    ["in brackets", ["(13)", "(9)", "(4)"]],
    ["with one decimal", ["13,5", "9,5", "4,0"]],
    ["grouped by a comma", ["2,500", "1,250", "1,250"]],
  ])("ENG-07@engine FR 7: written %s are all told as unread rows", (_, [total, first, second]) => {
    const lines = [
      ["Total expenses", total!],
      ["Shop", first!],
      ["Cafe", second!],
    ];
    const reading = read(operations, sheet("Summary", lines));
    expect(reading.unplaced).toHaveLength(3);
    expect(reading.review).toBe(true);
  });
});

describe("a summary sheet printed with currency words", () => {
  it.each(["zł", "грн", "kr"])("ENG-02@engine FR 7: with «%s» is skipped", (word) => {
    const lines = [
      ["Total income", `140,00 ${word}`],
      ["Total expenses", `-53,00 ${word}`],
    ];
    const reading = read(operations, sheet("Summary", lines));
    expect(reading.skippedSheets).toEqual([{ name: "Summary", reason: "no-operations" }]);
    expect(reading.unplaced).toHaveLength(2);
  });
});

it("ENG-02@engine FR 7: long cells of spaces keep the summary test linear", () => {
  const cells = Array.from({ length: 30 }, (_, i) => [`a${" ".repeat(32_000)}b`, String(i)]);
  const started = performance.now();
  summaryRows([...cells, ["Total income", "1"]]);
  // Without the bound one such row takes more than half a second.
  expect(performance.now() - started).toBeLessThan(3000);
});
