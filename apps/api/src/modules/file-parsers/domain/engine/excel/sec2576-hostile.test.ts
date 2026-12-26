// Security review of #2576: time and memory of hostile books, and operations that must not disappear.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { buildLedger } from "../ledger.ts";
import { findSheetTables, layoutOf, type TableRoles } from "../table/find.ts";
import { notStatement } from "./not-statement.ts";
import { placesOf } from "./places.ts";
import { repeatedSheets, type OperationSheet } from "./repeated.ts";
import { signedColumn } from "./signs.ts";
import { readStyles } from "./styles.ts";
import { book, num, oneSheet, row, text } from "./testing.ts";
import { CELL_KINDS } from "./values.ts";
import { readWorkbook } from "./workbook.ts";

const read = (file: Uint8Array) => {
  const found = readWorkbook(file, zlibUnzip);
  if (found.kind !== "book") throw new Error(found.reason);
  return found;
};
const cpu = (work: () => unknown): number => {
  const before = process.cpuUsage();
  work();
  return process.cpuUsage(before).user / 1_000;
};
/** How many times maps and sets are asked during the work: the same number on every machine, unlike its time. */
const lookups = (work: () => unknown): number => {
  const { get, has } = Map.prototype;
  const hasInSet = Set.prototype.has;
  let count = 0;
  Map.prototype.get = function (key) {
    count++;
    return get.call(this, key);
  };
  Map.prototype.has = function (key) {
    count++;
    return has.call(this, key);
  };
  Set.prototype.has = function (value) {
    count++;
    return hasInSet.call(this, value);
  };
  try {
    work();
  } finally {
    Object.assign(Map.prototype, { get, has });
    Set.prototype.has = hasInSet;
  }
  return count;
};
const tablesOf = (file: Uint8Array) => {
  const { sheets } = read(file);
  return { sheets, ...findSheetTables(sheets.map((sheet) => sheet.records.map((record) => record.cells))) };
};

const roles: TableRoles = {
  dateColumn: 0,
  amountColumns: [2],
  balanceColumn: null,
  stateColumn: null,
  descriptionColumns: [1],
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) => (/^\d{4}-/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" }),
  readFigure: (cell) =>
    /^-?\d+$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" },
  readState: () => ({ pending: false, open: false }),
};

describe("sec2576: hostile books", { timeout: 120_000 }, () => {
  it("ENG-13@engine FR 7: a format of digits and dashes costs no cube of its length", () => {
    const code = "0".repeat(127) + "-".repeat(127);
    const cells = Array.from({ length: 5_000 }, () => ({ text: "5", kind: CELL_KINDS.number, style: 0 }));
    expect(cpu(() => signedColumn(cells, [{ code, shows: null }]))).toBeLessThan(2_000);
  });

  it("ENG-13@engine FR 7: a deep styles part costs no square", () => {
    const n = 100_000;
    const part = `<styleSheet>${"<a>".repeat(n)}${"<numFmt/>".repeat(n)}${"</a>".repeat(n)}</styleSheet>`;
    expect(cpu(() => readStyles(Buffer.from(part)))).toBeLessThan(3_000);
  });

  it("IMP-01@engine FR 2: a long heading costs no square", () => {
    const heading = "основн".repeat(5_300);
    const rows =
      row(1, text("A1", "Дата"), ...["B1", "C1", "D1"].map((at) => text(at, heading))) +
      [2, 3, 4]
        .map((l) => row(l, num(`A${l}`, "46000", 1), ...["B", "C", "D"].map((c) => num(c + l, "5"))))
        .join("");
    const { cells, tables } = tablesOf(oneSheet(rows, { formats: [14] }));
    expect(tables).toHaveLength(1);
    expect(cpu(() => notStatement(cells, tables))).toBeLessThan(2_000);
  });

  it("ENG-13@engine FR 6: many repeated headers cost no square", () => {
    const n = 40_000;
    const head = (l: number) => row(l, text(`A${l}`, "Date"), text(`B${l}`, "Text"), text(`C${l}`, "Amount"));
    const operation = (l: number) =>
      row(l, num(`A${l}`, "46000", 1), text(`B${l}`, "Shop"), num(`C${l}`, "-5"));
    const rows = [head(1), operation(2), operation(3)];
    for (let l = 4; l < n; l++) rows.push(head(l));
    rows.push(operation(n));
    const { sheets, cells, tables } = tablesOf(oneSheet(rows.join(""), { formats: [14] }));
    const layouts = tables.map((table) => layoutOf(table, roles));
    const spent = cpu(() => buildLedger(cells, layouts, [], placesOf(sheets).unvalued));
    expect(spent).toBeLessThan(1_000);
  });

  it("ENG-13@engine FR 4: hidden sheets of many wide tables stay within the work of the book", () => {
    const headers = Array.from({ length: 100 }, (_, i) => `h${i}`);
    const table = (rows: number, name: string) => ({
      headers,
      dateColumn: 0,
      amountColumns: [99],
      identityColumns: [],
      rows: Array.from({ length: rows }, () => headers.map((_, i) => (i === 0 ? name : ""))),
    });
    const sheets = Array.from({ length: 300 }, (_, i) => ({
      name: `S${i}`,
      hidden: i % 3 === 0,
      unrecognised: 0,
      tables: i % 3 === 0 ? Array.from({ length: 60 }, () => table(1, "a")) : [table(60, "b")],
    }));
    const cells = sheets
      .flatMap((sheet) => sheet.tables)
      .reduce((sum, { rows }) => sum + rows.length * 100, 0);
    const asked = lookups(() => repeatedSheets(sheets));
    expect(asked).toBeGreaterThan(cells);
    // Asking every table of a hidden sheet again for each visible sheet takes more than 60 lookups a cell.
    expect(asked).toBeLessThan(8 * cells);
  });

  it("ENG-13@engine FR 4: long cells are not copied for every set of shared columns", () => {
    const long = "\u0001".repeat(30_000);
    const headers = Array.from({ length: 22 }, (_, i) => `h${i}`);
    const visible = {
      name: "V",
      hidden: false,
      unrecognised: 0,
      tables: [
        {
          headers,
          dateColumn: 0,
          amountColumns: [1],
          identityColumns: [],
          rows: Array.from({ length: 4 }, (_, r) => headers.map((_, i) => (i < 2 ? String(r) : long))),
        },
      ],
    };
    const hidden = Array.from({ length: 20 }, (_, k) => {
      const some = headers.filter((_, i) => i !== k + 2);
      const tables = [
        {
          headers: some,
          dateColumn: 0,
          amountColumns: [1],
          identityColumns: [],
          rows: [some.map(() => "z")],
        },
      ];
      return { name: `H${k}`, hidden: true, unrecognised: 0, tables };
    });
    // A clean start: garbage of the tests above, collected half way, would hide what the comparison holds.
    setFlagsFromString("--expose-gc");
    (runInNewContext("gc") as () => void)();
    const before = process.memoryUsage().heapUsed;
    let most = 0;
    const measured = new Proxy(visible.tables[0]!.rows, {
      get: (target, key, self) => {
        most = Math.max(most, process.memoryUsage().heapUsed - before);
        return Reflect.get(target, key, self) as unknown;
      },
    });
    repeatedSheets([{ ...visible, tables: [{ ...visible.tables[0]!, rows: measured }] }, ...hidden]);
    // The text itself is about 2.4 MB.
    expect(most / 1_000_000).toBeLessThan(60);
  });
});

describe("sec2576: operations that must not disappear", () => {
  it("ENG-13@engine FR 4: a row the hidden sheet has twice and a longer visible one has once keeps it", () => {
    const sheet = (name: string, hidden: boolean, amounts: string[]): OperationSheet => ({
      name,
      hidden,
      unrecognised: 0,
      tables: [
        {
          headers: ["Date", "Amount"],
          dateColumn: 0,
          amountColumns: [1],
          identityColumns: [],
          rows: amounts.map((amount) => ["2026-04-05", amount]),
        },
      ],
    });
    expect(repeatedSheets([sheet("V", false, ["-1", "-2", "-3"]), sheet("H", true, ["-1", "-1"])])).toEqual(
      [],
    );
  });

  it("ENG-13@engine FR 6: a line with only an amount formula between header and rows is no header line", () => {
    const formula = '<c r="B2"><f>Y1</f></c><c r="C2"><f>SUM(X1:X2)</f></c>';
    const operation = (l: number) =>
      row(l, num(`A${l}`, "46000", 1), text(`B${l}`, "Shop"), num(`C${l}`, "-5"));
    const rows =
      row(1, text("A1", "Date"), text("B1", "Text"), text("C1", "Amount")) +
      row(2, formula) +
      operation(3) +
      operation(4);
    const { sheets, cells, tables } = tablesOf(oneSheet(rows, { formats: [14] }));
    const layouts = tables.map((table) => layoutOf(table, roles));
    const { records } = buildLedger(cells, layouts, [], placesOf(sheets).unvalued);
    expect(records.map((record) => record.class)).toEqual([
      "header",
      "unrecognised",
      "operation",
      "operation",
    ]);
  });

  it("ENG-13@engine FR 4: an amount column the visible sheet does not have keeps the hidden sheet", () => {
    const sheet = (name: string, hidden: boolean, credit: string, amount: string): OperationSheet => ({
      name,
      hidden,
      unrecognised: 0,
      tables: [
        {
          headers: ["Date", "Paid out", credit],
          dateColumn: 0,
          amountColumns: [1, 2],
          identityColumns: [],
          rows: [["2026-04-05", "", amount]],
        },
      ],
    });
    // 900 came in on the hidden sheet, 5 on the visible one: other operations.
    expect(repeatedSheets([sheet("V", false, "Paid in", "5"), sheet("H", true, "Credit", "900")])).toEqual(
      [],
    );
  });

  it("ENG-13@engine FR 6: a value deeper in a cell is never read as an empty cell, also beside `is`", () => {
    for (const cell of [
      '<c r="A1"><is/><x><v>500</v></x></c>',
      '<c r="A1"><x><is><t>500</t></is></x></c>',
      '<c r="A1" t="inlineStr"><x><is><t>500</t></is></x></c>',
    ]) {
      expect(readWorkbook(oneSheet(row(1, cell, text("B1", "k"))), zlibUnzip)).toMatchObject({
        kind: "refused",
      });
    }
    expect(read(book({ sheets: [{ name: "A", rows: row(1, text("A1", "ok")) }] })).sheets).toHaveLength(1);
  });
});
