import { describe, expect, it } from "vitest";
import { alignedCells, askedColumns, tableOfRow, visibleColumns } from "./rowColumns.ts";
import { readingOf } from "./test/fixtures.ts";
import type { Reading } from "./readingApi.ts";

/** ENG-08@engine FR 2: which columns of the row the card shows. Synthetic readings only. */
type Columns = Reading["tables"][number]["columns"];
const columns = (...all: [string | null, string | null][]): Columns =>
  all.map(([header, role], column) => ({ column, header, role }));
const page = (...rows: string[][]) => rows.map((cells, i) => ({ row: i + 1, cells }));

describe("ENG-08@engine FR 2: the cells of the row under the file's own column names", () => {
  it("ENG-08@engine FR2: a column number indexes the cells of a shifted table", () => {
    const rows = page(["Bank", "", ""], ["", "Date", "Sum"], ["", "01.02", "5"]);
    const table = columns(["", "unused"], ["Date", "date"], ["Sum", null]);
    expect(alignedCells(table, rows, 3, rows[1]!.cells)).toEqual(["", "01.02", "5"]);
  });

  it("ENG-08@engine FR2: of a book whose sheets order their columns differently the cells are found by the header", () => {
    const rows = page(["Date", "Sum", "Note", "Рахунок"], ["01.02", "5", "tea", "B"]);
    const table = columns(["Note", null], ["Date", "date"], ["Sum", "amount"]);
    expect(alignedCells(table, rows, 2, rows[0]!.cells)).toEqual(["tea", "01.02", "5"]);
  });

  it("ENG-08@engine FR2: names that cannot be matched to the cells are not guessed", () => {
    const rows = page(["Date", "Sum"], ["01.02", "5"]);
    expect(alignedCells(columns(["Posted", null], ["Total", null]), rows, 2, rows[0]!.cells)).toBeNull();
  });

  it("ENG-08@engine FR2: a table with no header is read by place", () => {
    const table = columns([null, "date"], [null, null]);
    expect(alignedCells(table, page(["01.02", "5"]), 1, null)).toEqual(["01.02", "5"]);
  });

  it("ENG-08@engine FR2: the row's table is the last one that starts at or before its record", () => {
    const [first] = readingOf([]).tables;
    const reading = readingOf([], {
      tables: [first!, { ...first!, firstRecord: 2 }],
      lines: [
        { record: 1, row: 2, text: null },
        { record: 4, row: 6, text: null },
      ],
    });
    expect(tableOfRow(reading, 2)?.firstRecord).toBe(0);
    expect(tableOfRow(reading, 6)?.firstRecord).toBe(2);
    expect(tableOfRow(reading, 9)).toBeNull();
  });
});

describe("ENG-08@engine FR 2: the columns the open question is about", () => {
  const roles = (amount: number) => ({ answers: { tables: { "0": { roles: { amount } } } } });

  it("ENG-08@engine FR2: the columns its variants name", () => {
    const reading = readingOf([
      { field: "amount", variants: [roles(2), roles(3)] },
      {
        field: "primary-date",
        variants: [0, 1].map((primaryDate) => ({ answers: { tables: { "0": { primaryDate } } } })),
      },
    ]);
    expect([...askedColumns(reading, 0, ["0:amount"])].sort()).toEqual([2, 3]);
    expect([...askedColumns(reading, 0, ["row"])].sort()).toEqual([0, 1, 2, 3]);
  });

  it("ENG-08@engine FR2: a question that names no column is about the columns of its role", () => {
    const table = {
      firstRecord: 0,
      rows: 1,
      columns: columns(["Date", "date"], ["Sum", "amount"], ["Left", "balance"]),
    };
    const reading = readingOf(
      [
        {
          field: "direction",
          variants: ["as-marked", "reversed"].map((value) => ({
            answers: { tables: { "0": { direction: [{ field: "table", value: value as "reversed" }] } } },
          })),
        },
      ],
      { tables: [{ ...readingOf([]).tables[0]!, ...table }] },
    );
    expect([...askedColumns(reading, 0, ["0:direction"])]).toEqual([1]);
  });
});

describe("ENG-08@engine FR 2: about six useful columns", () => {
  const table = columns(
    ["Id", null],
    ["Date", "date"],
    ["Code", null],
    ["Text", "description"],
    ["Out", "debit"],
    ["In", "credit"],
    ["Cur", "currency"],
    ["Left", "balance"],
    ["", null],
    ["Empty", null],
  );
  const cells = ["7", "01.02", "x", "tea", "5", "", "EUR", "90", "", ""];
  const names = (of: readonly { column: number }[]) => of.map((c) => c.column);

  it("ENG-08@engine FR2: the asked ones, then date, description, amounts, currency and balance, in file order", () => {
    const shown = visibleColumns(table, cells, new Set());
    expect(names(shown.few)).toEqual([1, 3, 4, 5, 6, 7]);
    // A column with neither a name nor a cell is nothing to show, even in the whole row.
    expect(names(shown.all)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 9]);
    expect(names(visibleColumns(table, cells, new Set([2])).few)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
