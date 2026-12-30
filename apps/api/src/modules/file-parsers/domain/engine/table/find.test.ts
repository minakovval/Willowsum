import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  findSheetTables,
  findTables,
  layoutOf,
  NO_VALUE_MARKS,
  NothingToImportError,
  splitTable,
  TableOrderError,
  type FoundTable,
  type RecordLedger,
  type SplitRecord,
  type TableRoles,
} from "../index.ts";
import { expectLinearGrowth } from "../../../growth.test-helper.ts";

// Synthetic readers: an ISO date and a plain decimal. Roles are what a caller would know; the finder names none.
const readDate: TableRoles["readDate"] = (cell) =>
  /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
const readFigure: TableRoles["readFigure"] = (cell) =>
  /^-?\d+(\.\d+)?$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" };

const roles = (over: Partial<TableRoles> = {}): TableRoles => ({
  dateColumn: 0,
  amountColumns: [2],
  balanceColumn: null,
  stateColumn: null,
  descriptionColumns: [1],
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate,
  readFigure,
  readState: () => ({ pending: false, open: false }),
  ...over,
});

function records(text: string): readonly SplitRecord[] {
  const found = splitTable(text);
  if (found.kind !== "split") throw new Error(found.reason);
  return found.candidates[0]!.records;
}

/** Finds the tables of a text and reads each with the roles given for it, in order. */
function read(text: string, ...tables: Partial<TableRoles>[]) {
  const split = records(text);
  const cells = split.map((record) => record.cells);
  const found = findTables(cells);
  const layouts = found.map((table, i) => layoutOf(table, roles(tables[i] ?? tables[0])));
  return {
    found,
    ledger: buildLedger(
      cells,
      layouts,
      split.map((record) => record.marks),
    ),
  };
}

const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}`;
const operations = (count: number) =>
  Array.from({ length: count }, (_, i) => `${day(i)};Shop ${i};-${i + 1}.50`);
const HEADER = "Date;Payee;Amount";
const file = (...lines: string[]) => lines.join("\n");

const ofClass = (ledger: RecordLedger, cls: string) => ledger.records.filter((r) => r.class === cls);
const verdict = (ledger: RecordLedger, index: number) => [
  ledger.records[index]!.class,
  ledger.records[index]!.reason,
];
const ranges = (found: readonly FoundTable[]) =>
  found.map((t) => [t.headerRecords, t.firstRecord, t.lastRecord, t.columns]);

describe("ENG-02@engine FR 5: the header", () => {
  it("ENG-02@engine AC7: a file without a header gives all 20 operations", () => {
    const { found, ledger } = read(file(...operations(20)));
    expect(ranges(found)).toEqual([[[], 0, 19, 3]]);
    expect(ledger.counts).toMatchObject({ operation: 20, header: 0, unrecognised: 0 });
    expect(found[0]!.shapes.map((s) => [s.date, s.figure, s.text])).toEqual([
      [20, 0, 0],
      [0, 0, 20],
      [0, 20, 0],
    ]);
  });

  it("ENG-02@engine AC7: a header repeated after the 50th record stays a header", () => {
    const body = operations(60);
    const { found, ledger } = read(file(HEADER, ...body.slice(0, 50), HEADER, ...body.slice(50)));
    expect(ranges(found)).toEqual([[[0, 51], 1, 61, 3]]);
    expect(ledger.counts).toMatchObject({ operation: 60, header: 2, unrecognised: 0 });
  });

  it.each([1, 2, 3])("ENG-02@engine FR 5: a header of %i lines is the header", (lines) => {
    const header = ["Account;movements;", "Booked;;Money", HEADER].slice(3 - lines);
    const { found, ledger } = read(file("Bank", "", ...header, ...operations(3)));
    expect(found[0]!.headerRecords).toEqual(header.map((_, i) => i + 2));
    expect(ledger.counts).toMatchObject({ header: lines, operation: 3, intro: 1, empty: 1 });
  });

  it("ENG-02@engine FR 5: a fourth line above the data is intro, not header", () => {
    const { found } = read(file("One;two;", "Three;four;", "Five;six;", HEADER, ...operations(3)));
    expect(found[0]!.headerRecords).toEqual([1, 2, 3]);
  });

  it("ENG-02@engine FR 5: a line with a date, a figure or another number of cells is no header", () => {
    for (const line of ["2026-03-01;Card;Money", "Card 40;Money;", "Name;John"]) {
      const { found } = read(file(line, ...operations(3)));
      expect(found.flatMap((t) => t.headerRecords)).not.toContain(0);
    }
  });

  it("ENG-02@engine FR 5: a dated first record with the columns of the file is data, not intro", () => {
    const { found, ledger } = read(file("2026-03-01;Opening;-1", ";Undated;-2", ...operations(3)));
    expect(found[0]!.firstRecord).toBe(0);
    expect(ledger.counts.intro).toBe(0);
  });

  it("ENG-02@engine edge case 15: an undated first record without a header is in the table and unrecognised", () => {
    const { ledger } = read(file(";Unknown;-3", ...operations(3)));
    expect(verdict(ledger, 0)).toEqual(["unrecognised", "too-few-undated-records"]);
  });

  it.each(["-4 грн", "4 zł", "5.-", "Rs 5"])(
    "ENG-02@engine FR 5: a row with the amount «%s» is not a header line",
    (amount) => {
      const table = [HEADER, `;Bakery;${amount}`, ...operations(3)];
      const { found, ledger } = read(file(...table, `;Bakery;${amount}`, ...operations(3)));
      expect(found.flatMap((t) => t.headerRecords)).not.toContain(1);
      expect(found.flatMap((t) => t.headerRecords)).not.toContain(5);
      expect(ledger.records[5]!.class).toBe("unrecognised");
    },
  );

  it("ENG-02@engine FR 5: a header may have a number in its words", () => {
    const { found } = read(file("Date;Payee 1;Amount 2", ...operations(3)));
    expect(found[0]!.headerRecords).toEqual([0]);
  });

  it("ENG-02@engine FR 5: a lone dated intro line of another width is intro", () => {
    const { found, ledger } = read(file("Period;2026-03-01", HEADER, ...operations(3)));
    expect(ranges(found)).toEqual([[[1], 2, 4, 3]]);
    expect(ledger.records[0]!.class).toBe("intro");
  });

  it("ENG-02@engine FR 5: a line of text inside a table stays with its operation", () => {
    const { found, ledger } = read(
      file(HEADER, "2026-03-01;Shop;-1", ";more about the shop;", "2026-03-02;Cafe;-2"),
    );
    expect(found).toHaveLength(1);
    expect(verdict(ledger, 2)).toEqual(["continuation", "text-of-operation-above"]);
  });

  it("ENG-02@engine FR 5: a line of text under the last row still continues it", () => {
    const { ledger } = read(file(HEADER, "2026-03-01;Shop;-1", ";more about the shop;", "Thank you"));
    expect(ledger.records.map((r) => r.class)).toEqual(["header", "operation", "continuation", "footer"]);
  });
});

describe("ENG-02@engine FR 4: data above the first header is not intro", () => {
  const table = [HEADER, ...operations(4)];
  const above = (line: string) => {
    const cells = [line, ...table].map((text) => text.split(";"));
    const [found] = findTables(cells.slice(1));
    const layout = layoutOf(found!, roles());
    // A table whose start was found too low: the line stands above its header.
    return buildLedger(cells, {
      ...layout,
      headerRecords: new Set([1]),
      firstRecord: 2,
      lastRecord: cells.length - 1,
    });
  };

  it.each(["2026-02-27;Shop;-5.00", "2026-02-27;Shop;-5.00;;", "2026-02-27;Shop;-5.00;page 1"])(
    "ENG-02@engine FR 4: «%s», shaped like the rows of the table, waits for a person",
    (line) => {
      expect(verdict(above(line), 0)).toEqual(["unrecognised", "outside-table"]);
    },
  );

  it.each([
    "Period;2026-01-01;2026-01-31",
    "Opening balance;1000.00",
    "IBAN;XX00 0000 0000 0000",
    "IBAN XX00 0000 0000 0000;;",
    "Printed on;2026-02-01;",
    "2026-02-01;Printed;",
    "Cards;;2",
    "Period 2026-01-01;Total;5",
  ])("ENG-02@engine FR 4: «%s» stays intro", (line) => {
    expect(verdict(above(line), 0)).toEqual(["intro", "before-table"]);
  });

  it("ENG-02@engine FR 4: debit and credit columns half empty still tell a lost row", () => {
    const rows = ["2026-03-01;a;-1;", "2026-03-02;b;;2", "2026-03-03;c;-3;", "2026-03-04;d;;4"];
    const cells = ["2026-02-27;x;;9", "Date;Payee;Out;In", ...rows].map((text) => text.split(";"));
    const [found] = findTables(cells.slice(1));
    const ledger = buildLedger(cells, {
      ...layoutOf(found!, roles({ amountColumns: [2, 3] })),
      headerRecords: new Set([1]),
      firstRecord: 2,
      lastRecord: 5,
    });
    expect(verdict(ledger, 0)).toEqual(["unrecognised", "outside-table"]);
  });
});

describe("ENG-02@engine FR 4: the first rows of a table are not lost as intro", () => {
  /** A reader that knows a currency word: the shape of «-4 грн» is text. */
  const WORDED: Partial<TableRoles> = {
    readFigure: (cell, column) => readFigure(cell.replace(/ грн$/, ""), column),
  };

  it.each([1, 7])("ENG-02@engine edge case 15: %i undated rows under the header are seen", (count) => {
    const undated = Array.from({ length: count }, (_, i) => `;Bakery;-12${i}.50 грн`);
    const { found, ledger } = read(file("Bank", HEADER, ...undated, ...operations(3)), WORDED);
    expect(ranges(found)).toEqual([[[1], 2, count + 4, 3]]);
    expect(ledger.counts).toMatchObject({ intro: 1, header: 1, unrecognised: count, operation: 3 });
  });

  it.each([true, false])(
    "ENG-02@engine FR 4: a first row off the text columns is seen, header %s",
    (headed) => {
      const line = (...[date, payee, amount]: [string, string, string]) =>
        date.padEnd(12) + payee.padEnd(14) + amount.padStart(10);
      const rows = Array.from({ length: 30 }, (_, i) =>
        line(day(i), `Shop ${"abcdefg"[i % 7]}`, `-${i + 10}.50`),
      );
      const long = "2026-03-01  A very long description of a shop   -999.99";
      const { ledger } = read(file(...(headed ? [line("Date", "Payee", "Amount")] : []), long, ...rows));
      expect(ledger.records[headed ? 1 : 0]!.class).toBe("unrecognised");
      expect(ledger.counts).toMatchObject({ operation: 30, intro: 0, header: headed ? 1 : 0 });
    },
  );
});

describe("ENG-02@engine FR 5: a line of words inside a table", () => {
  const rows = operations(3);

  it("ENG-02@engine FR 5: with the same width and shapes below, it is a row for a person, not a header", () => {
    const { found, ledger } = read(file(HEADER, ...rows, "Pending;Card payment;soon", ...rows));
    expect(found).toHaveLength(1);
    expect(ledger.records[4]).toMatchObject({ class: "unrecognised", marks: ["possible-header"] });
    expect(ledger.counts).toMatchObject({ header: 1, operation: 6 });
  });

  it("ENG-02@engine FR 5: after a blank line it may head a table, and its record says so", () => {
    const { found, ledger } = read(file(HEADER, ...rows, "", "Day;Shop;Sum", ...rows));
    expect(found).toHaveLength(2);
    expect(ledger.records[5]).toMatchObject({ class: "header", marks: ["possible-header"] });
    expect(ledger.records[0]!.marks).toEqual([]);
  });

  it("ENG-02@engine FR 5: a repeated header carries no doubt; other shapes below start a table", () => {
    const repeated = read(file(HEADER, ...rows, HEADER, ...rows));
    expect(repeated.ledger.records[4]).toMatchObject({ class: "header", marks: [] });
    const other = read(
      file(HEADER, ...rows, "Booked;Merchant;Sum", "Cafe;2026-03-03;-5"),
      {},
      { dateColumn: 1, descriptionColumns: [0] },
    );
    expect(other.found).toHaveLength(2);
    expect(other.ledger.records[4]).toMatchObject({ class: "header", marks: [] });
  });
});

const ACCOUNT = ["Date;Payee;Amount", "2026-03-01;Shop;-10", "2026-03-02;Salary;900"];
const CARD = ["Card;Booked;Merchant;Amount", "*1234;2026-03-03;Cafe;-5", "*1234;2026-03-04;Fuel;-45"];
const CARD_ROLES = { dateColumn: 1, amountColumns: [3], descriptionColumns: [2] };

describe("ENG-02@engine FR 7: several tables and sheets", () => {
  it.each([[[]], [[""]], [["", "Card ****"]]])(
    "ENG-02@engine AC4: an account table and a card table one under another are read by their own columns %j",
    (between) => {
      const { found, ledger } = read(file(...ACCOUNT, ...between, ...CARD), {}, CARD_ROLES);
      expect(found.map((t) => t.columns)).toEqual([3, 4]);
      expect(ofClass(ledger, "operation").map((r) => r.date)).toEqual([
        "2026-03-01",
        "2026-03-02",
        "2026-03-03",
        "2026-03-04",
      ]);
      expect(ledger.counts).toMatchObject({ header: 2, unrecognised: 0 });
      expect(ledger.records).toHaveLength(6 + between.length);
    },
  );

  it("ENG-02@engine AC4: a second table of the same width with other columns starts at its header", () => {
    const second = ["Booked;Merchant;Sum", "Cafe;2026-03-03;-5", "Fuel;2026-03-04;-45"];
    const { found } = read(file(...ACCOUNT, ...second), {}, { dateColumn: 1, descriptionColumns: [0] });
    expect(ranges(found)).toEqual([
      [[0], 1, 2, 3],
      [[3], 4, 5, 3],
    ]);
  });

  it.each([
    ["nothing", [], []],
    ["a line of two cells", ["", "Card;*1234"], []],
    ["a padded line of two cells", ["", "Card;*1234;;"], []],
    ["a line under the header", [""], ["Card 1234"]],
  ])("ENG-02@engine AC4: the same columns in another order start a table after %s", (_, above, under) => {
    const { found, ledger } = read(
      file(
        ...["Date;Payee;Amount;Balance", "2026-03-01;Shop;-10;90", "2026-03-02;Bar;-11;79"],
        ...above,
        "Date;Payee;Balance;Amount",
        ...under,
        ...["2026-03-03;Cafe;500;-5", "2026-03-04;Fuel;455;-45"],
      ),
      { balanceColumn: 3 },
      { balanceColumn: 2, amountColumns: [3] },
    );
    const header = 3 + above.length;
    expect(found.map((t) => t.headerRecords)).toEqual([[0], [header]]);
    expect(ledger.records[header]).toMatchObject({ class: "header", marks: ["possible-header"] });
  });

  it("ENG-02@engine AC4: digits in a header that repeats words of the first do not hide its table", () => {
    const { found, ledger } = read(
      file(
        ...["Date;Payee;Amount;Balance", "2026-03-01;Shop;-10;90", ""],
        ...["Date;Payee;Balance;Amount 2026", "2026-03-03;Cafe;500;-5"],
      ),
      { balanceColumn: 3 },
      { balanceColumn: 2, amountColumns: [3] },
    );
    expect(found.map((t) => t.headerRecords)).toEqual([[0], [3]]);
    expect(ledger.records[3]).toMatchObject({ class: "header", marks: ["possible-header"] });
  });

  it("ENG-02@engine FR 5: a line of one cell keeps the lines of the intro out of the header", () => {
    const { ledger } = read(file("Owner;John;", "Card 1234;;", HEADER, ...operations(3)));
    expect(ledger.counts).toMatchObject({ intro: 2, header: 1, operation: 3 });
  });

  it("ENG-02@engine FR 7: a headed table without amounts under the operations is found by itself", () => {
    const { found } = read(file(...ACCOUNT, "", "Booked;Note", "2026-03-05;closed"));
    expect(ranges(found)).toEqual([
      [[0], 1, 2, 3],
      [[4], 5, 5, 2],
    ]);
  });

  it("ENG-02@engine FR 5: a row of words with a «no value» mark is not taken for a header", () => {
    const { found, ledger } = read(file(...ACCOUNT, "", "Cheque;Deposit;n/a", "2026-03-05;Bar;-1"));
    expect(found).toHaveLength(1);
    expect(verdict(ledger, 4)).toEqual(["unrecognised", "date-unreadable"]);
  });

  it("ENG-02@engine FR 7: a title that may or may not start a table is marked as a doubt", () => {
    const { found } = read(file(HEADER, "2026-03-01;Shop;-1", "note;text;", "2026-03-02;Cafe;-2"));
    expect(found[0]!.doubts).toEqual([{ kind: "possible-header", record: 2 }]);
  });

  it("ENG-02@engine FR 7: rows of another width with no header are marked, not made a table", () => {
    const { found, ledger } = read(file(...operations(3), "2026-03-09;a;b;-1", "2026-03-09;c;d;-2"));
    expect(found).toHaveLength(1);
    expect(found[0]!.doubts).toEqual([{ kind: "other-width-run", record: 4 }]);
    expect(ofClass(ledger, "unrecognised").map((r) => r.index)).toEqual([3, 4]);
  });

  it("ENG-02@engine AC9: two sheets of different structure give 20 operations, each by its own columns", () => {
    const first = [["Date", "Payee", "Amount"], ...operations(10).map((line) => line.split(";"))];
    const second = [
      ["Statement of the card", "", "", ""],
      ["Sum", "Booked", "Type", "Merchant"],
      ...Array.from({ length: 10 }, (_, i) => [`-${i + 1}`, day(i), "card", `Cafe ${i}`]),
    ];
    const { cells, tables, sheetStarts } = findSheetTables([first, second]);
    expect(sheetStarts).toEqual([0, 11]);
    expect(tables.map((t) => [t.headerRecords, t.firstRecord, t.lastRecord])).toEqual([
      [[0], 1, 10],
      [[12], 13, 22],
    ]);
    const ledger = buildLedger(cells, [
      layoutOf(tables[0]!, roles()),
      layoutOf(tables[1]!, roles({ dateColumn: 1, amountColumns: [0], descriptionColumns: [3] })),
    ]);
    expect(ledger.counts).toMatchObject({ operation: 20, header: 2, intro: 1, unrecognised: 0 });
  });

  it("ENG-02@engine FR 7: the same header on two sheets does not join them into one table", () => {
    const sheet = ACCOUNT.map((line) => line.split(";"));
    expect(findSheetTables([sheet, sheet]).tables.map((t) => t.firstRecord)).toEqual([1, 4]);
  });

  it.each([
    ["dates without a year", "01 Mar;Shop;-10.00", "02 Mar;Bar;-11.00"],
    ["amounts with a currency word", "2026-03-01;Shop;-10.00 zł", "2026-03-02;Bar;-11.00 zł"],
  ])("ENG-02@engine AC4: a first table with %s is not intro of the second", (_, ...rows) => {
    for (const header of [[HEADER], []]) {
      const { found } = read(file(...header, ...rows, "", ...CARD), {}, CARD_ROLES);
      expect(found.map((t) => t.columns)).toEqual([3, 4]);
      expect(found[0]).toMatchObject({ firstRecord: header.length, lastRecord: header.length + 1 });
    }
  });

  it("ENG-02@engine FR 4: one operation without a header above another table waits for a person", () => {
    const { ledger } = read(file("2026-03-01;Shop;-10", "", ...CARD), CARD_ROLES);
    expect(verdict(ledger, 0)).toEqual(["unrecognised", "outside-table"]);
    expect(ledger.counts.operation).toBe(2);
  });

  it("ENG-02@engine FR 7: tables that overlap are refused", () => {
    const cells = ACCOUNT.map((line) => line.split(";"));
    const [table] = findTables(cells);
    const layout = layoutOf(table!, roles());
    expect(() => buildLedger(cells, [layout, layout])).toThrow(TableOrderError);
  });

  it("ENG-02@engine FR 7: a file in which no table is found still accounts for every record", () => {
    expect(() => buildLedger([["2026-03-01 no table -5"]], [])).toThrow(NothingToImportError);
    expect(() => buildLedger([["Dear customer"]], [])).toThrow(NothingToImportError);
    expect(findTables([["Dear customer"]])).toEqual([]);
  });
});

describe("ENG-02@engine FR 8: a record with another number of cells", () => {
  const eight = (i: number) => `${day(i)};a;-${i + 1};b;c;d;e;f`;

  it("ENG-02@engine edge case 1: a record of 9 cells in a file of 8 columns is in the report", () => {
    const { ledger } = read(file("A;B;C;D;E;F;G;H", eight(0), `${eight(1)};g`, eight(2)));
    expect(verdict(ledger, 2)).toEqual(["unrecognised", "cell-count-differs"]);
    expect(ledger.counts).toMatchObject({ operation: 2, unrecognised: 1 });
  });

  it("ENG-02@engine FR 8: trailing empty cells are ignored when empty in every record of the table", () => {
    const { ledger } = read(file(HEADER, "2026-03-01;Shop;-1;;", "2026-03-02;Cafe;-2"));
    expect(ledger.counts).toMatchObject({ operation: 2, unrecognised: 0 });
    const padded = read(file(`${HEADER};`, ...operations(3)));
    expect(padded.ledger.counts).toMatchObject({ operation: 3, unrecognised: 0 });
  });

  it("ENG-02@engine FR 8: a trailing cell filled in one record is not ignored in the others", () => {
    const { ledger } = read(
      file(HEADER, "2026-03-01;Shop;-1;", "2026-03-02;Cafe;-2;extra", "2026-03-03;Bar;-3"),
    );
    expect(ledger.records.slice(1).map((r) => r.reason)).toEqual([
      "cell-count-differs",
      "cell-count-differs",
      "date-and-amount",
    ]);
  });

  it("ENG-02@engine FR 8: a short record under a header of more columns is not dropped", () => {
    const { ledger } = read(file(HEADER, "2026-03-01;Shop;-1", "2026-03-02;Cafe"));
    expect(verdict(ledger, 2)).toEqual(["unrecognised", "cell-count-differs"]);
  });

  const none = (ledger: RecordLedger) =>
    ofClass(ledger, "operation").every((r) => r.index !== 1) && ledger.records[1]!.class === "unrecognised";

  it("ENG-02@engine edge case 9: «-1,200.00,» under «Date,Description,Amount,Fee» is no operation of -1.00", () => {
    const { ledger } = read(
      file("Date,Description,Amount,Fee", "2026-03-02,Rent,-1,200.00,", "2026-03-03,Coffee,-4.50,"),
    );
    expect(none(ledger)).toBe(true);
    expect(ledger.counts.operation).toBe(1);
  });

  it.each([
    ["Fee", "-1,200.00,", ["-4.50,0.50", "-3.50,0.50", "-2.50,0.10"], [2]],
    ["Credit", "1,200.00,", [",40.50", ",30.50", "3.50,"], [2, 3]],
  ])(
    "ENG-02@engine edge case 9: a cut amount is no operation when the «%s» column holds figures",
    (name, cutAmount, others, amountColumns) => {
      const { ledger } = read(
        file(
          `Date,Description,Amount,${name}`,
          `2026-03-02,Rent,${cutAmount}`,
          ...others.map((rest, i) => `${day(i)},Shop,${rest}`),
        ),
        { amountColumns },
      );
      expect(verdict(ledger, 1)).toEqual(["unrecognised", "cell-count-differs"]);
      expect(ledger.counts).toMatchObject({ operation: 3, unrecognised: 1 });
    },
  );

  it("ENG-02@engine FR 8: an extra delimiter at the end of every record is not a cut amount", () => {
    const rows = ["-1;200.00;", "-4.50;195.50;", "-3.50;192.00;"].map((rest, i) => `${day(i)};Shop;${rest}`);
    const { ledger } = read(file("Date;Payee;Amount;Balance", ...rows), { balanceColumn: 3 });
    expect(ledger.counts).toMatchObject({ operation: 3, unrecognised: 0 });
  });

  it("ENG-02@engine edge case 13: an unquoted thousands comma is named and gives no operation of -1.00", () => {
    const { ledger } = read(
      file("Date,Description,Amount,Note", "2026-03-02,Rent,-1,200.00", "2026-03-03,Coffee,-4.50,"),
    );
    expect(none(ledger)).toBe(true);
    expect(verdict(ledger, 1)).toEqual(["unrecognised", "maybe-thousands-comma"]);
  });

  it.each(["1", "-12", "+999", "(5", "-$1", "USD -1", "-EUR 999", "\u200e-1"])(
    "ENG-02@engine FR 8: «%s» before three digits in a column of text is suspect",
    (amount) => {
      const { ledger } = read(
        file("A;B;C;D", `2026-03-02;Rent;${amount};200`, "2026-03-03;x;-4;card", "2026-03-03;y;-5;"),
      );
      expect(verdict(ledger, 1)).toEqual(["unrecognised", "maybe-thousands-comma"]);
    },
  );

  it("ENG-02@engine FR 8: several cut rows do not turn the column into a column of figures", () => {
    const rent = (i: number) => `${day(i)},Rent,-1,200.00`;
    const { ledger } = read(file("A,B,C,D", rent(0), rent(1), rent(2), "2026-03-09,Coffee,-4.50,"));
    expect(ledger.counts).toMatchObject({ operation: 1, unrecognised: 3 });
  });

  it("ENG-02@engine FR 8: a figure beside a column that is mostly figures is not suspect", () => {
    const { ledger } = read(
      file("A;B;C;D", "2026-03-02;a;-1;250", "2026-03-03;b;-4.50;1245.50", "2026-03-04;c;-2.10;1243.40"),
      { balanceColumn: 3 },
    );
    expect(ledger.counts).toMatchObject({ operation: 3, unrecognised: 0 });
  });
});

describe("ENG-02@engine FR 9: no value", () => {
  it.each([...NO_VALUE_MARKS, "—", "N/A", "X", "NULL", ""])(
    "ENG-02@engine FR 9: «%s» is no value in date, amount and balance, and text in a description",
    (mark) => {
      const { ledger } = read(
        file(
          "A;B;C;D",
          `2026-03-01;${mark};-1;${mark}`,
          `2026-03-02;Cafe;${mark};5`,
          `${mark};c;-2;${mark}`,
          `;d;-3;`,
        ),
        { balanceColumn: 3 },
      );
      expect(ledger.records[1]).toMatchObject({ class: "operation" });
      expect(verdict(ledger, 2)).toEqual(["unrecognised", "no-amount"]);
      expect(ledger.records[3]).toMatchObject({ class: "operation", marks: ["date-from-row-above"] });
    },
  );

  it("ENG-02@engine edge case 4: a balance cell «n/a» is empty, not 0: the reader is never asked", () => {
    const asked: string[] = [];
    const { ledger } = read(file("A;B;C;D", "2026-03-01;Shop;-1;n/a"), {
      balanceColumn: 3,
      readFigure: (cell, column) => {
        asked.push(cell);
        return readFigure(cell, column);
      },
    });
    expect(asked).toContain("-1");
    expect(asked).not.toContain("n/a");
    expect(ledger.counts).toMatchObject({ operation: 1, balance: 0 });
  });
});

describe("ENG-02@engine FR 4: nothing is lost outside a table", () => {
  const body = [HEADER, ...operations(4), "Printed by the bank"].map((line) => line.split(";"));

  it("ENG-02@engine FR 4: records with dates or figures past a wrong end of a table wait for a person", () => {
    const [table] = findTables(body);
    const ledger = buildLedger(body, { ...layoutOf(table!, roles()), lastRecord: 2 });
    expect(ledger.records.slice(3).map((r) => [r.class, r.reason])).toEqual([
      ["unrecognised", "outside-table"],
      ["unrecognised", "outside-table"],
      ["footer", "after-table"],
    ]);
  });

  it("ENG-02@engine FR 4: an undated row under the last one waits for a person when only the reader knows its amount", () => {
    const rows = ["Payee;Date;Amount", "Shop;2026-03-01;-10.50 гривень", "Cafe;2026-03-02;-20.50 гривень"];
    const byDate: Partial<TableRoles> = {
      dateColumn: 1,
      descriptionColumns: [0],
      readFigure: (cell, column) => readFigure(cell.replace(/ гривень$/, ""), column),
    };
    const last = read(file(...rows, "Bakery;;-120.50 гривень", "Printed;by;bank"), byDate).ledger;
    expect(verdict(last, 3)).toEqual(["unrecognised", "outside-table"]);
    expect(verdict(last, 4)).toEqual(["footer", "after-table"]);
    // Between two tables the readers of the one above count too.
    const cells = [...rows, "Bakery;;-120.50 гривень", ...CARD].map((line) => line.split(";"));
    const [table] = findTables(cells.slice(0, 3));
    const [card] = findTables(cells.slice(4));
    const ledger = buildLedger(cells, [
      layoutOf(table!, roles(byDate)),
      { ...layoutOf(card!, roles(CARD_ROLES)), headerRecords: new Set([4]), firstRecord: 5, lastRecord: 6 },
    ]);
    expect(verdict(ledger, 3)).toEqual(["unrecognised", "outside-table"]);
  });

  it("ENG-02@engine FR 4: a whole row left in one cell past the end waits for a person", () => {
    const cells = [...body, ["2026-03-09   Shop   -4.00"], ["Page 1 of 3"]];
    const { tables } = findSheetTables([cells]);
    const ledger = buildLedger(cells, layoutOf(tables[0]!, roles()));
    expect(ledger.records.slice(6).map((r) => r.class)).toEqual(["unrecognised", "footer"]);
  });

  it("ENG-02@engine FR 4: figures between two tables are not taken for intro", () => {
    const cells = [...ACCOUNT, "Carried;900", ...CARD].map((line) => line.split(";"));
    const [first, second] = findTables(cells);
    const ledger = buildLedger(cells, [
      { ...layoutOf(first!, roles()), lastRecord: 2 },
      layoutOf(second!, roles(CARD_ROLES)),
    ]);
    expect(verdict(ledger, 3)).toEqual(["unrecognised", "outside-table"]);
  });

  it("ENG-02@engine edge case 6: one unclosed quote among 30 operations costs that record only", () => {
    const lines = operations(30);
    lines[14] = `${day(14)};"Shop;-15.50`;
    const { ledger } = read(file(HEADER, ...lines));
    expect(ledger.counts).toMatchObject({ operation: 29, unrecognised: 1 });
    expect(verdict(ledger, 15)).toEqual(["unrecognised", "stray-quote"]);
  });

  it("ENG-02@engine FR 3: a doubtful quoted field keeps its mark in the ledger", () => {
    const text = file(HEADER, ...operations(5), '2026-03-09;"Invoice\nfor; two; things\nthanks";-9');
    expect(records(text)[6]!.marks).toEqual(["doubtful-quote"]);
    const { ledger } = read(text);
    expect(ledger.records[6]).toMatchObject({ class: "operation", marks: ["doubtful-quote"] });
  });

  it("ENG-02@engine FR 3: two operations joined by a lost quote are unrecognised, not one operation", () => {
    const usDate: TableRoles["readDate"] = (cell) =>
      /^\d\d\/\d\d\/\d\d$/.test(cell) ? { kind: "value", value: "2026-03-03" } : { kind: "unreadable" };
    const shops = Array.from(
      { length: 30 },
      (_, i) => `03/${String(i + 1).padStart(2, "0")}/26,Shop ${i},-5`,
    );
    const joined = ['03/03/26,"Pay, 2","-3.52', '03/04/26","Two', 'lines 3",-4.53'];
    const text = file("Date,Payee,Amount", ...shops.slice(0, 15), ...joined, ...shops.slice(15));
    const { ledger } = read(text, { readDate: usDate });
    expect(ledger.counts).toMatchObject({ operation: 30, unrecognised: 1 });
    expect(ledger.records[16]).toMatchObject({
      class: "unrecognised",
      reason: "cell-count-differs",
      marks: ["doubtful-quote"],
    });
  });

  it("ENG-02@engine FR 3: a line of a cut description that looks like an operation carries a mark", () => {
    const cut = ["2026-03-03;Pay 2", "2026-03-04;Fake;-9.99", 'end 3";-4.53'];
    const lines = operations(30);
    const { ledger } = read(file(HEADER, ...lines.slice(0, 15), ...cut, ...lines.slice(15)));
    expect(verdict(ledger, 16)).toEqual(["unrecognised", "cell-count-differs"]);
    expect(ledger.records[17]).toMatchObject({ class: "operation", marks: ["doubtful-quote"] });
    expect(verdict(ledger, 18)).toEqual(["unrecognised", "cell-count-differs"]);
  });

  it("ENG-02@engine FR 4: every record of generated files is in exactly one class", () => {
    let seed = 20261225;
    const pick = <T>(values: readonly T[]): T => {
      seed = (seed * 48271) % 2147483647;
      return values[seed % values.length]!;
    };
    const cell = () => pick(["", "", "2026-03-01", "-5", "200", "text", "Name", "-"]);
    for (let run = 0; run < 500; run += 1) {
      const sheet = () =>
        Array.from({ length: pick([0, 1, 3, 8, 30]) }, () =>
          Array.from({ length: pick([1, 3, 4, 4, 4, 5]) }, cell),
        );
      const { cells, tables } = findSheetTables([sheet(), sheet()]);
      let ledger: RecordLedger;
      try {
        ledger = buildLedger(
          cells,
          tables.map((table) => layoutOf(table, roles())),
        );
      } catch (error) {
        ledger = (error as NothingToImportError).ledger;
      }
      expect(ledger.records.map((r) => r.index)).toEqual(cells.map((_, i) => i));
      for (const table of tables) {
        for (const header of table.headerRecords) {
          expect(cells[header]!.join()).not.toMatch(/\d\d/);
        }
      }
    }
  });
});

describe("ENG-02@engine FR 7: cost", () => {
  it("ENG-02@engine FR 7: 100 000 records and long runs of titles are read in linear time", () => {
    /** The four hostile shapes, each 1/`part` of the full size. */
    const shapes = (part: number) => {
      const rows = Array.from({ length: 60_000 / part }, (_, i) => [day(i), "Shop", `-${i}.00`, "", "x"]);
      const titles = Array.from({ length: 40_000 / part }, (_, i) => [
        "Name",
        i % 2 ? "Two" : "One",
        "",
        "",
        "",
      ]);
      return [
        () => [...rows, ...titles],
        () => [...titles, ...rows],
        () => rows.flatMap((row, i) => (i % 3 ? [row] : [row, titles[i % titles.length]!])),
        () =>
          Array.from({ length: 2000 / part }, () => Array.from({ length: 512 }, () => "1".repeat(60) + "x")),
      ];
    };
    const readAll = (cells: string[][]) => () => {
      const tables = findTables(cells);
      try {
        buildLedger(
          cells,
          tables.map((table) => layoutOf(table, roles())),
        );
      } catch (error) {
        expect(error).toBeInstanceOf(NothingToImportError);
      }
    };
    // A sixteenth keeps the measuring cheap: the full size dominates this test and is read once.
    const part = shapes(16);
    shapes(1).forEach((full, i) => expectLinearGrowth(16, readAll(part[i]!()), readAll(full())));
  }, 120_000);

  it("ENG-02@engine FR 7: a wide table is read in time that grows with its columns", () => {
    const table = (columns: number) =>
      Array.from({ length: 2000 }, () => Array.from({ length: columns }, () => "1".repeat(60) + "x"));
    const [narrow, wide] = [table(32), table(512)];
    expectLinearGrowth(
      16,
      () => findTables(narrow),
      () => findTables(wide),
    );
  }, 120_000);
});

describe("tables of random records", () => {
  it("never overlap, and no record or operation goes missing", () => {
    let seed = 7;
    const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
    const pieces = [
      "",
      "Date",
      "Text",
      "Amount",
      "2026-01-02",
      "10.50",
      "1,234",
      "-3",
      "EUR",
      "N/A",
      "Total",
    ];
    const operation = ["2026-01-02", "shop", "10.50", "EUR", "5"];
    const header = ["Date", "Text", "Amount", "EUR", "Balance"];
    const isOperation = (cells: readonly string[]) => cells[0] === operation[0] && cells[2] === operation[2];
    for (let round = 0; round < 10_000; round += 1) {
      const width = 3 + Math.floor(random() * 3);
      const cells = Array.from({ length: 1 + Math.floor(random() * 25) }, () => {
        const kind = random();
        if (kind < 0.6) return operation.slice(0, width);
        if (kind < 0.7) return header.slice(0, width);
        if (kind < 0.75) return [""];
        return Array.from({ length: 1 + Math.floor(random() * 6) }, () => pieces[Math.floor(random() * 11)]!);
      });
      const found = findTables(cells);
      let end = -1;
      for (const table of found) {
        expect(Math.min(table.firstRecord, ...table.headerRecords)).toBeGreaterThan(end);
        expect(table.lastRecord).toBeGreaterThanOrEqual(table.firstRecord);
        end = table.lastRecord;
      }
      expect(end).toBeLessThan(cells.length);
      let ledger: RecordLedger;
      try {
        ledger = buildLedger(
          cells,
          found.map((table) => layoutOf(table, roles())),
          cells.map(() => []),
        );
      } catch (error) {
        // A refusal is visible, and never happens when operations are most of the filled records under their own header.
        expect(error).toBeInstanceOf(NothingToImportError);
        const filled = cells.filter((record) => record.some((cell) => cell !== ""));
        if (found.every((table) => table.columns === width)) {
          expect(cells.filter(isOperation).length).toBeLessThanOrEqual(filled.length / 2);
        }
        continue;
      }
      expect(ledger.records).toHaveLength(cells.length);
      ledger.records.forEach((record, index) => {
        if (isOperation(cells[index]!)) expect(["operation", "unrecognised"]).toContain(record.class);
      });
    }
  }, 60_000);
});

describe("ENG-02@engine FR 4, FR 7, FR 8: guards against a lost or changed row", () => {
  const cellsOf = (...lines: string[]) => lines.map((line) => line.split(";"));

  it("ENG-02@engine FR 4: a marked line with a digit under the table waits for a person, an unmarked one is footer", () => {
    const cells = [...cellsOf(...ACCOUNT), ["Shop 5 paid"]];
    const layouts = findTables(cells).map((table) => layoutOf(table, roles()));
    expect(verdict(buildLedger(cells, layouts, [[], [], [], ["off-grid"]]), 3)).toEqual([
      "unrecognised",
      "outside-table",
    ]);
    expect(verdict(buildLedger(cells, layouts), 3)).toEqual(["footer", "after-table"]);
  });

  it("ENG-02@engine FR 4: an undated row with a stray quote passes no date down", () => {
    const cells = cellsOf(HEADER, "2026-03-01;a;-1", ";b;-2", ";c;-3", ";d;-4");
    const layouts = findTables(cells).map((table) => layoutOf(table, roles()));
    const ledger = buildLedger(cells, layouts, [[], [], ["stray-quote"], [], []]);
    expect(verdict(ledger, 3)).toEqual(["unrecognised", "no-date-above"]);
  });

  it("ENG-02@engine FR 8: a tie in the next column keeps the cut amount suspect", () => {
    const { ledger } = read(
      file("A;B;C;D", "2026-03-02;Rent;-1;200", "2026-03-03;x;-4.50;card", "2026-03-04;y;-5.50;7.50"),
    );
    expect(verdict(ledger, 1)).toEqual(["unrecognised", "maybe-thousands-comma"]);
  });

  it("ENG-02@engine FR 7: a header of another width starts a table though the shapes under it are the same", () => {
    const { found } = read(file(...ACCOUNT, "Booked;Merchant;Sum;Note", "2026-03-03;Cafe;-5;lunch"));
    expect(ranges(found)).toEqual([
      [[0], 1, 2, 3],
      [[3], 4, 4, 4],
    ]);
  });

  it("ENG-02@engine FR 5: words with an empty first cell after a blank line start no table", () => {
    const { found } = read(file(...ACCOUNT, "", ";more;words", "2026-03-03;Cafe;-5"));
    expect(ranges(found)).toEqual([[[0], 1, 5, 3]]);
  });

  it("ENG-02@engine FR 4: undated rows with a currency word above the first dated one are rows, not intro", () => {
    const rows = [";Shop;-549 грн", "03 Mar;Cafe;-4 Kč", "2026-03-16;Bakery;-3 грн"];
    expect(ranges(findTables(cellsOf(...rows)))).toEqual([[[], 0, 2, 3]]);
    // The same above a headed table of another width, with one dated row only.
    const wide = ["-549 грн;;;Shop", "-465 грн;133.00;;Cafe", "-46 грн;87.00;2026-03-16;Shop"];
    expect(ranges(findTables(cellsOf(...wide, ...ACCOUNT)))).toEqual([
      [[], 0, 2, 4],
      [[3], 4, 5, 3],
    ]);
  });

  it("ENG-02@engine FR 4: an undated row with a currency word ends the last table and is no footer", () => {
    const { found, ledger } = read(file(...ACCOUNT, ";Shop;-4 грн", "Printed by the bank"));
    expect(ranges(found)).toEqual([[[0], 1, 3, 3]]);
    expect(ledger.records.slice(3).map((record) => record.class)).toEqual(["unrecognised", "footer"]);
  });

  it("ENG-02@engine FR 5: usual lines above a header stay intro", () => {
    const intro = ["Statement of account", "Holder;John", "Card 1234", "Period;01.03.2026;31.03.2026"];
    const { found, ledger } = read(file(...intro, "Opening balance;100.00 EUR", ...ACCOUNT));
    expect(ranges(found)).toEqual([[[5], 6, 7, 3]]);
    expect(ledger.records.slice(0, 5).map((record) => record.class)).toEqual(Array(5).fill("intro"));
  });
});

describe("ENG-02@engine FR 4, FR 8: a money row is never lost or changed without a mark", () => {
  it.each([
    ["Fee", ["-1,200.00,", "-2,300.00,", "-4.50,0.50"], [2]],
    ["Credit", ["1,200.00,", "2,300.00,", ",40.50"], [2, 3]],
  ])(
    "ENG-02@engine edge case 9: cut amounts are no operations when most records are cut, «%s» column",
    (name, rests, amountColumns) => {
      const rows = rests.map((rest, i) => `${day(i)},Shop,${rest}`);
      const { ledger } = read(file(`Date,Description,Amount,${name}`, ...rows), { amountColumns });
      expect(verdict(ledger, 1)).toEqual(["unrecognised", "cell-count-differs"]);
      expect(verdict(ledger, 2)).toEqual(["unrecognised", "cell-count-differs"]);
      expect(ledger.counts).toMatchObject({ operation: 1, unrecognised: 2 });
    },
  );

  it.each(["€ 5,-", "€5.-", "CHF 5.-", "грн -5", "5,- €"])(
    "ENG-02@engine FR 5: a row with the amount «%s» is not a header line, repeated or not",
    (amount) => {
      const row = `;Bakery;${amount}`;
      const { found, ledger } = read(file(HEADER, row, ...operations(3), row, ...operations(3)));
      expect(ranges(found)).toEqual([[[0], 1, 8, 3]]);
      expect([1, 5].map((index) => ledger.records[index]!.class)).toEqual(["unrecognised", "unrecognised"]);
    },
  );

  it.each(["~5", "-4 гривні"])(
    "ENG-02@engine FR 4: a header line with «%s» is marked, for it may be a row",
    (amount) => {
      const row = `;Bakery;${amount}`;
      const { ledger } = read(file(HEADER, row, ...operations(3), row, ...operations(3)));
      for (const index of [1, 5]) {
        expect(ledger.records[index]).toMatchObject({ class: "header", marks: ["possible-header"] });
      }
      expect(ledger.records[0]).toMatchObject({ class: "header", marks: [] });
    },
  );

  it("ENG-02@engine FR 5: a short word with a number stays a header's", () => {
    const { found } = read(file("Date;Payee;Fee 1", ...operations(3)));
    expect(found[0]!.headerRecords).toEqual([0]);
  });

  it.each([
    ["two rows without a date", ["Payee;State;Amount", "Shop;hold;-10.00", "Bar;hold;-11.00"]],
    ["one row with a day and a month", [HEADER, "03 Mar;Shop;-10.00"]],
  ])("ENG-02@engine AC4: a first table of %s is not intro of a dated one", (_, first) => {
    const { found, ledger } = read(file(...first, "", ...CARD), {}, CARD_ROLES);
    expect(found.map((t) => t.headerRecords)).toEqual([[0], [first.length + 1]]);
    expect(ledger.counts).toMatchObject({ intro: 0, unrecognised: first.length - 1, operation: 2 });
  });

  it("ENG-02@engine FR 7: the time for many numbered titles in a row does not grow with their square", () => {
    const titled = (length: number) => {
      const run = Array.from({ length }, () => ["Date", "Payee", "Total 2026"]);
      const cells = [HEADER.split(";"), ["2026-03-01", "Shop", "-1"], ...run, ["2026-03-02", "Bar", "-2"]];
      return () => findTables(cells);
    };
    expectLinearGrowth(8, titled(12_500), titled(100_000));
  }, 60_000);
});
