// Leftovers of #2514: balances, totals, the choice of a reading and the table finder. Every file here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { TABLE_LIMITS } from "../../table.ts";
import {
  buildLedger,
  chooseReading,
  findTables,
  layoutOf,
  splitTable,
  type ReadingOperation,
  type RecordLedger,
  type TableRoles,
} from "../index.ts";
import { findFigures, type FigureRecord } from "./totals.ts";
import { looksLikeData, looksLikeRow, rowShape } from "./values.ts";

const readDate: TableRoles["readDate"] = (cell) =>
  /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
const readFigure: TableRoles["readFigure"] = (cell) =>
  /^-?\d+(\.\d+)?$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" };

function read(lines: readonly string[], over: Partial<TableRoles> = {}): RecordLedger {
  const split = splitTable(lines.join("\n"));
  if (split.kind !== "split") throw new Error(split.reason);
  const records = split.candidates[0]!.records;
  const cells = records.map((record) => record.cells);
  const roles: TableRoles = {
    dateColumn: 0,
    descriptionColumns: [1],
    amountColumns: [2],
    balanceColumn: null,
    stateColumn: null,
    balanceRecords: new Set(),
    totalRecords: new Set(),
    readDate,
    readFigure,
    readState: () => ({ pending: false, open: false }),
    ...over,
  };
  return buildLedger(
    cells,
    findTables(cells).map((table) => layoutOf(table, roles)),
    records.map((record) => record.marks),
  );
}

const at = (ledger: RecordLedger, index: number) => ledger.records[index]!;

describe("ENG-02@engine FR 6: balances and totals that could pass without a question", () => {
  const HEADER = "Date;Payee;Amount;Balance";

  it("ENG-02@engine FR 6: «New Balance» between operations, printed as an amount, is asked", () => {
    const ledger = read(
      [
        HEADER,
        "2026-03-01;Opening balance;;100.00",
        "2026-03-01;a;10.00;110.00",
        "2026-03-02;b;20.00;130.00",
        "2026-03-03;New Balance;130.00;",
        "2026-03-04;c;5.00;135.00",
      ],
      { balanceColumn: 3 },
    );
    expect(at(ledger, 4)).toMatchObject({ class: "unrecognised", reason: "balance-or-operation" });
    expect(ledger.openChoices.map(({ record }) => record)).toContain(4);
  });

  it("ENG-02@engine FR 6: «New Balance» in the balance column or after the last operation stays a balance", () => {
    const column = read(
      [HEADER, "2026-03-01;a;10;110", "2026-03-02;New Balance;;110", "2026-03-03;b;5;115"],
      {
        balanceColumn: 3,
      },
    );
    expect(at(column, 2)).toMatchObject({ class: "balance" });
    const last = read(
      [
        HEADER,
        "2026-03-01;Opening balance;;100.00",
        "2026-03-01;a;10.00;110.00",
        "2026-03-02;New Balance;110.00;",
      ],
      { balanceColumn: 3 },
    );
    expect(at(last, 3)).toMatchObject({ class: "balance" });
  });

  it("ENG-02@engine FR 6: beside an asked total, the balances make no wordless row a total", () => {
    const record = (index: number, amount: string, over: Partial<FigureRecord> = {}): FigureRecord => ({
      index,
      wording: "other",
      known: null,
      sound: true,
      amount: new Decimal(amount),
      balance: null,
      dated: true,
      pending: false,
      ...over,
    });
    const balance = (index: number, value: string) =>
      record(index, "0", { wording: "balance", amount: null, balance: new Decimal(value) });
    const proven = [
      balance(0, "100"),
      record(1, "-10", { balance: new Decimal("90") }),
      record(2, "-20", { balance: new Decimal("70") }),
      record(3, "-30"),
      balance(4, "70"),
    ];
    expect(findFigures(proven, true).findings.get(3)).toBe("total-by-balance");
    const asked = [
      ...proven,
      record(5, "-1", { balance: new Decimal("69") }),
      record(6, "-2", { balance: new Decimal("67") }),
      record(7, "-3", { wording: "total" }),
      record(8, "-4", { balance: new Decimal("60") }),
    ];
    const { findings, sumLike } = findFigures(asked, true);
    expect(findings.get(7)).toBe("total-or-operation");
    expect(findings.get(3)).toBeUndefined();
    expect(sumLike.has(3)).toBe(true);
  });

  it.each(["", "n/a"])("ENG-02@engine FR 4: «Total debits;%s» is no text of the operation above", (cell) => {
    const ledger = read(["Date;Payee;Amount", "2026-03-01;a;-1", `;Total debits;${cell}`]);
    expect(at(ledger, 2)).toMatchObject({ class: "unrecognised", reason: "no-amount" });
  });

  it("ENG-02@engine FR 4: other text without an amount still continues the operation above", () => {
    const ledger = read(["Date;Payee;Amount", "2026-03-01;a;-1", ";second line;"]);
    expect(at(ledger, 2)).toMatchObject({ class: "continuation" });
  });
});

describe("ENG-02@engine FR 2: readings that differ only in the unchecked oldest row", () => {
  const operation = (line: number, amount: string): ReadingOperation => ({
    line,
    date: "2026-03-01",
    amount: new Decimal(amount),
    description: "",
    pending: false,
  });
  const proven = { operations: [operation(1, "-1"), operation(2, "-2")], proven: true, unchecked: [1] };

  it("ENG-02@engine FR 2: are a question", () => {
    const other = { operations: [operation(1, "-10"), operation(2, "-2")], proven: false };
    expect(chooseReading([proven, other])).toMatchObject({ kind: "open", variants: [0, 1] });
  });

  it("ENG-02@engine FR 2: a difference in a checked row is decided by the proof", () => {
    const other = { operations: [operation(1, "-10"), operation(2, "-20")], proven: false };
    expect(chooseReading([proven, other])).toMatchObject({ kind: "decided", reading: 0, reason: "proven" });
  });
});

describe("ENG-02 the checks of records outside tables are bounded", () => {
  it("ENG-02@engine FR 4: a cell longer than a table may have is not walked word by word", () => {
    const long = `2026-03-01 -5.00${" x".repeat(TABLE_LIMITS.maxCellChars)}`;
    expect(looksLikeData([long])).toBe(false);
    expect(looksLikeData(["2026-03-01 -5.00 x"])).toBe(true);
  });
});

describe("ENG-02 the table finder: a short row's missing cells", () => {
  it("ENG-02@engine FR 8: counts them as empty in every column", () => {
    const [table] = findTables([
      ["Date", "Payee", "Amount", "", ""],
      ["2026-03-01", "a", "-1", "x y"],
      ["2026-03-02", "b", "-2"],
      ["2026-03-03", "c", "-3"],
    ]);
    expect(table!.shapes.map((shape) => shape.empty)).toEqual([0, 0, 0, 2, 3]);
  });
});

// The guard conditions #2514 lists as having no test of their own.
describe("ENG-02 guards of the shapes of rows", () => {
  it("ENG-02@engine FR 4: a date of a form only its column tells is a date in a row", () => {
    expect(rowShape("Mar 5, 2026")).toBe("date");
    expect(rowShape("20260305")).toBe("date");
  });

  it("ENG-02@engine FR 4: a record of several cells is judged by the shapes of a row", () => {
    expect(looksLikeData(["Coffee", "03 Mar"])).toBe(true);
    expect(looksLikeData(["03 Mar"])).toBe(false);
  });

  it("ENG-02@engine FR 4: a date and a figure alone are no row, a third filled cell makes one", () => {
    expect(looksLikeRow(["2026-03-01", "-1", ""])).toBe(false);
    expect(looksLikeRow(["2026-03-01", "-1", "a"])).toBe(true);
  });
});

describe("ENG-02 guards of the table finder", () => {
  it("ENG-02@engine FR 7: rows without a date above the first dated one do not stay a table of their own", () => {
    const tables = findTables([
      ["a", "x y", "z", "5"],
      ["2026-03-01", "b", "-1"],
      ["2026-03-02", "c", "-2"],
    ]);
    expect(tables.map((table) => table.firstRecord)).toEqual([1]);
  });

  it("ENG-02@engine FR 5: two shared words make a numbered title a header, one does not", () => {
    const cells = (title: string[]) => [
      ["Date", "Payee", "Amount"],
      ["2026-03-01", "a", "-1"],
      ["2026-03-02", "b", "-2"],
      [],
      title,
      ["2026-03-03", "c", "-3"],
    ];
    expect(findTables(cells(["Date", "Payee", "Amount 2026"])).flatMap((t) => t.headerRecords)).toContain(4);
    expect(findTables(cells(["Date", "Store", "Amount 2026"])).flatMap((t) => t.headerRecords)).toEqual([0]);
  });

  it("ENG-02@engine FR 7: a title of another width starts another table, though the shapes repeat", () => {
    const tables = findTables([
      ["Date", "Payee", "Amount", "Fee"],
      ["2026-03-01", "a", "-1", "-3"],
      ["When", "Shop", "Sum"],
      ["2026-03-02", "b", "-2"],
    ]);
    expect(tables.map((table) => table.columns)).toEqual([4, 3]);
  });
});
