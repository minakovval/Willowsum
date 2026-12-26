import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { buildLedger } from "../ledger.ts";
import { findSheetTables, layoutOf, type TableRoles } from "../table/find.ts";
import { accountCell } from "./account.ts";
import { placesOf } from "./places.ts";
import { repeatedSheets, type OperationSheet } from "./repeated.ts";
import { book, num, oneSheet, row, text, type SheetSpec } from "./testing.ts";
import { CELL_KINDS } from "./values.ts";
import { readWorkbook, type Book } from "./workbook.ts";

const read = (file: Uint8Array): Book => {
  const found = readWorkbook(file, zlibUnzip);
  if (found.kind !== "book") throw new Error(found.reason);
  return found;
};

const ISO = /^\d{4}-\d\d-\d\d$/;
const roles: TableRoles = {
  dateColumn: 0,
  amountColumns: [2],
  balanceColumn: null,
  stateColumn: null,
  descriptionColumns: [1],
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) =>
    cell === ""
      ? { kind: "empty" }
      : ISO.test(cell)
        ? { kind: "value", value: cell }
        : { kind: "unreadable" },
  readFigure: (cell) => {
    if (cell === "") return { kind: "empty" };
    return /^-?\d+(\.\d+)?$/.test(cell)
      ? { kind: "value", value: new Decimal(cell) }
      : { kind: "unreadable" };
  },
  readState: () => ({ pending: false, open: false }),
};

const ledgerOf = (rows: string, gap = true) => {
  const { sheets } = read(oneSheet(rows, { formats: [14] }));
  const found = findSheetTables(sheets.map((sheet) => sheet.records.map((record) => record.cells)));
  const layouts = found.tables.map((table) => layoutOf(table, roles));
  return buildLedger(found.cells, layouts, [], gap ? placesOf(sheets).unvalued : null);
};
const classes = (rows: string) => ledgerOf(rows).records.map((record) => record.class);

const formula = (reference: string, f = "SUM(C2:C3)") => `<c r="${reference}"><f>${f}</f></c>`;
const header = row(1, text("A1", "Date"), text("B1", "Description"), text("C1", "Amount"));
const operation = (line: number) =>
  row(line, num(`A${line}`, String(46000 + line), 1), text(`B${line}`, "Coffee"), num(`C${line}`, "-5"));

describe("operations whose values were never stored", () => {
  const two = header + operation(2) + operation(3);

  it("ENG-13@engine FR 6: a row of formulas right under a table stays visible, also several", () => {
    const rows = two + row(4, formula("A4", "A3"), formula("C4")) + row(5, formula("C5"));
    expect(
      ledgerOf(rows, false)
        .records.slice(3)
        .map((r) => r.class),
    ).toEqual(["footer", "footer"]);
    expect(ledgerOf(rows).records.slice(3)).toMatchObject([
      { class: "unrecognised", reason: "outside-table" },
      { class: "unrecognised", reason: "outside-table" },
    ]);
  });

  it("ENG-13@engine FR 6: a formula date and amount stay visible after a blank line too", () => {
    const rows = two + row(6, formula("A6", "A3"), text("B6", "Rent"), formula("C6"));
    expect(classes(rows).at(-1)).toBe("unrecognised");
  });

  it("ENG-13@engine FR 6: such a row between the header and the first operation is no header line", () => {
    const rows = header + row(2, formula("A2", "A3"), formula("C2")) + operation(3) + operation(4);
    expect(ledgerOf(rows, false).counts.header).toBe(2);
    expect(classes(rows)).toEqual(["header", "unrecognised", "operation", "operation"]);
  });

  it("ENG-13@engine FR 6: such a row under a table stays visible when the next table has other columns", () => {
    const first = two + row(4, formula("A4", "A3"), text("B4", "Rent"), formula("C4"));
    const second = [1, 2, 3].map((line) =>
      line === 1
        ? row(1, text("A1", "Description"), text("B1", "Date"), text("D1", "Amount"))
        : row(line, text(`A${line}`, "Tea"), num(`B${line}`, String(46000 + line), 1), num(`D${line}`, "-6")),
    );
    const { sheets } = read(
      book({
        sheets: [
          { name: "A", rows: first },
          { name: "B", rows: second.join("") },
        ],
        formats: [14],
      }),
    );
    const found = findSheetTables(sheets.map((s) => s.records.map((record) => record.cells)));
    const other = { ...roles, dateColumn: 1, amountColumns: [3], descriptionColumns: [0] };
    const layouts = found.tables.map((table, i) => layoutOf(table, i === 0 ? roles : other));
    const ledger = buildLedger(found.cells, layouts, [], placesOf(sheets).unvalued);
    expect(ledger.records[3]).toMatchObject({ class: "unrecognised", reason: "outside-table" });
  });

  it("ENG-13@engine FR 6: totals, intro and footer lines are not flagged", () => {
    const after = two + row(5, formula("C5", "SUM(C2:C3)"));
    const worded = two + row(4, text("A4", "Printed by the bank"));
    const above = row(1, text("A1", "Statement"), formula("C1", "1")) + row(3, text("A3", "Account 7"));
    const table = row(5, text("A5", "Date"), text("B5", "Description"), text("C5", "Amount"));
    for (const rows of [after, worded, above + table + operation(6) + operation(7)]) {
      expect(classes(rows)).not.toContain("unrecognised");
    }
  });

  it(
    "ENG-13@engine FR 6: without formulas the ledger is the same, and a text «=» is no formula",
    {
      timeout: 30_000,
    },
    () => {
      let seed = 7;
      const pick = <T>(of: readonly T[]): T => of[(seed = (seed * 48271) % 2147483647) % of.length]!;
      const CELLS = ["", "2026-04-05", "-5", "12.50", "Total", "Date", "Amount", '="00123"', "====", "=A1"];
      for (let n = 0; n < 2000; n++) {
        const rows = Array.from({ length: pick([2, 4, 7, 9]) }, (_, i) => {
          const cells = ["A", "B", "C"].map((name) => ({ name, value: pick(CELLS) }));
          return row(
            i + 1,
            ...cells.filter((c) => c.value !== "").map((c) => text(c.name + (i + 1), c.value)),
          );
        }).join("");
        const outcome = (gap: boolean): unknown => {
          try {
            return ledgerOf(rows, gap).records;
          } catch (error) {
            return (error as Error).message;
          }
        };
        expect(outcome(true)).toEqual(outcome(false));
      }
    },
  );
});

describe("account numbers", () => {
  it("ENG-13@engine edge case 1: 20 digits stored as a number are marked and choose no account", () => {
    const sheet = read(
      oneSheet(row(1, num("A1", "26003001234567890123"), text("B1", "26003001234567890123"))),
    ).sheets[0]!;
    const [stored, worded] = sheet.records[0]!.cells.map((cell, i) =>
      accountCell(cell, sheet.kinds[0]![i] as typeof CELL_KINDS.number),
    );
    expect(stored).toEqual({ number: null, mark: "digits-may-be-lost" });
    expect(worded).toEqual({ number: "26003001234567890123", mark: null });
  });

  it("ENG-13@engine FR 3: up to 15 digits are kept; 16 are not", () => {
    expect(accountCell("123456789012345", CELL_KINDS.number).number).toBe("123456789012345");
    expect(accountCell("1234567890123450", CELL_KINDS.number).mark).toBe("digits-may-be-lost");
    for (const [cell, kind] of [
      ["-5", CELL_KINDS.number],
      ["1.5", CELL_KINDS.number],
      ["=A1", CELL_KINDS.formula],
      [" ", CELL_KINDS.text],
    ] as const) {
      expect(accountCell(cell, kind)).toEqual({ number: null, mark: null });
    }
  });
});

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ["2026-04-05", `Shop ${i % 3}`, String(-1 - (i % 4))]);
const sheet = (name: string, hidden: boolean, rows: string[][], more: Partial<OperationSheet> = {}) => ({
  name,
  hidden,
  unrecognised: 0,
  tables: [
    { headers: ["Date", "Details", "Amount"], dateColumn: 0, amountColumns: [2], identityColumns: [1], rows },
  ],
  ...more,
});

describe("hidden rows and sheets", () => {
  it("ENG-13@engine FR 4: every row can be asked whether its row or sheet is hidden", () => {
    const sheets: SheetSpec[] = [
      { name: "A", rows: row(1, text("A1", "x")) + `<row r="2" hidden="1">${text("A2", "y")}</row>` },
      { name: "B", rows: row(1, text("A1", "z")), state: "hidden" },
    ];
    const found = read(book({ sheets }));
    const places = placesOf(found.sheets);
    expect([0, 1, 2].map((record) => places.at(record))).toEqual([
      { sheet: 0, record: 0, hidden: false },
      { sheet: 0, record: 1, hidden: true },
      { sheet: 1, record: 0, hidden: true },
    ]);
    expect([found.hiddenRows, found.hiddenSheets]).toEqual([1, 1]);
  });

  it("ENG-13@engine edge case 6: a hidden sheet with the same 20 operations is left out and named", () => {
    const moved = {
      headers: ["Amount", "Note", "date "],
      dateColumn: 2,
      amountColumns: [0],
      identityColumns: [],
      rows: rowsOf(20)
        .reverse()
        .map(([date, , amount]) => [amount!, "copy", date!]),
    };
    expect(
      repeatedSheets([sheet("Operations", false, rowsOf(20)), sheet("Copy", true, [], { tables: [moved] })]),
    ).toEqual([{ sheet: 1, name: "Copy", of: 0, ofName: "Operations" }]);
  });

  it("ENG-13@engine FR 4: one row without its own row keeps the whole hidden sheet", () => {
    const visible = sheet("V", false, rowsOf(12));
    const twice = [...rowsOf(12), rowsOf(1)[0]!];
    const other = rowsOf(12).map((cells, i) => (i === 5 ? [cells[0]!, "Else", cells[2]!] : cells));
    for (const rows of [twice, other]) {
      expect(repeatedSheets([visible, sheet("H", true, rows)])).toEqual([]);
    }
    expect(repeatedSheets([visible, sheet("H", true, rowsOf(12), { unrecognised: 1 })])).toEqual([]);
  });

  it("ENG-13@engine FR 4: an amount, text or currency column the other sheet lacks keeps the hidden sheet", () => {
    const table = (headers: string[], row: string[], amountColumns: number[], identityColumns: number[]) => ({
      tables: [{ headers, dateColumn: 0, amountColumns, identityColumns, rows: [row] }],
    });
    const day = "2026-04-05";
    const pairs = [
      [
        table(["Date", "Text", "Debit", "Money in"], [day, "Pay", "", "100"], [2, 3], [1]),
        table(["Date", "Text", "Debit", "Credit"], [day, "Pay", "", "250"], [2, 3], [1]),
      ],
      [
        table(["Date", "Text", "Amount"], [day, "Coffee", "-5"], [2], [1]),
        table(["Date", "Merchant", "Amount"], [day, "Taxi", "-5"], [2], [1]),
      ],
      [
        table(["Date", "Text", "Amount"], [day, "Fee", "-5"], [2], [1]),
        table(["Date", "Text", "Amount", "Currency"], [day, "Fee", "-5", "USD"], [2], [1, 3]),
      ],
    ];
    for (const [visible, hidden] of pairs) {
      expect(repeatedSheets([sheet("V", false, [], visible), sheet("H", true, [], hidden)])).toEqual([]);
    }
  });

  it("ENG-13@engine FR 4: without a shared date and amount nothing is compared", () => {
    for (const headers of [
      ["Date", "Details", "Sum"],
      ["When", "Details", "Amount"],
      ["", "", ""],
    ]) {
      const tables = [{ headers, dateColumn: 0, amountColumns: [2], identityColumns: [], rows: rowsOf(3) }];
      expect(repeatedSheets([sheet("V", false, rowsOf(3)), sheet("H", true, [], { tables })])).toEqual([]);
    }
  });

  it("ENG-13@engine FR 4: of two hidden copies without a visible one the second is left out", () => {
    expect(
      repeatedSheets([sheet("V", false, []), sheet("H1", true, rowsOf(4)), sheet("H2", true, rowsOf(4))]),
    ).toEqual([{ sheet: 2, name: "H2", of: 1, ofName: "H1" }]);
  });

  it("ENG-13@engine FR 4: many hidden sheets stay within the work of the book", () => {
    const many = Array.from({ length: 1_000 }, (_, i) =>
      sheet(`S${i}`, i % 2 === 1, rowsOf(i % 2 === 1 ? 40 : 39)),
    );
    const before = process.cpuUsage();
    repeatedSheets(many);
    expect(process.cpuUsage(before).user / 1_000).toBeLessThan(3_000);
  });
});
