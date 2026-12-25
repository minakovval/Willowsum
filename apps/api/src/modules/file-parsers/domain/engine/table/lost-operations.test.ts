import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  chooseReading,
  findTables,
  layoutOf,
  NothingToImportError,
  readingOf,
} from "../index.ts";
import { splitTable, type RecordLedger, type TableRoles } from "../index.ts";

const roles: TableRoles = {
  dateColumn: 0,
  descriptionColumns: [1],
  amountColumns: [2],
  balanceColumn: null,
  stateColumn: null,
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) =>
    /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" },
  readFigure: (cell) =>
    /^-?\d+(\.\d+)?$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" },
  readState: () => ({ pending: false, open: false }),
};

/** Every reading of a text with its ledger, in the order of the splitter. */
function readAll(...lines: string[]) {
  const split = splitTable(lines.join("\n"));
  if (split.kind !== "split") throw new Error(split.reason);
  return split.candidates.map(({ records }) => {
    const cells = records.map((record) => record.cells);
    const layouts = findTables(cells).map((table) => layoutOf(table, roles));
    let ledger: RecordLedger;
    try {
      ledger = buildLedger(
        cells,
        layouts,
        records.map((record) => record.marks),
      );
    } catch (error) {
      if (!(error instanceof NothingToImportError)) throw error;
      ledger = error.ledger;
    }
    return { ledger, reading: readingOf(records, layouts, ledger) };
  });
}
const OPERATIONS = [
  "Date;Payee;Amount",
  "2026-03-02;Food;-4.50",
  "2026-03-03;Rent;-10.00",
  "2026-03-04;Fuel;-7.25",
];
const HEADER = "Date,Description,Amount";

describe("ENG-02@engine: no operation is lost without a mark", () => {
  it.each([
    ["an empty period", ["2026-03-01,Opening balance,500.00", "2026-03-31,Closing balance,500.00"]],
    ["its own operations", ["2026-03-01,a,-5.00", "2026-03-31,b,-6.00", ",Total,-11.00"]],
  ])("ENG-02@engine FR 2: a proof of %s does not hide rows of another delimiter", (_, summary) => {
    for (const lines of [
      [HEADER, ...summary, "", ...OPERATIONS],
      [...OPERATIONS, "", HEADER, ...summary],
    ]) {
      const readings = readAll(...lines).map(({ reading }) => reading);
      const choice = chooseReading(readings);
      // A question, or the reading with the three operations: never the one that leaves them out.
      const taken = choice.kind === "decided" ? readings[choice.reading]!.operations.length : choice.kind;
      expect(["open", 3]).toContain(taken);
    }
  });

  it.each([
    [";", "a comma in the text"],
    ["|", "a comma in the text"],
    ["   ", "a comma in the text"],
    [":", "no comma"],
  ])("ENG-02@engine FR 2: rows parted by «%s» with %s are not hidden by a proof", (delimiter, text) => {
    const shop = text === "no comma" ? "Shop" : "Shop, Kyiv";
    const rows = [2, 3, 4].map((day) => [`2026-03-0${day}`, shop, `-${day}.50`].join(delimiter));
    for (const summary of [
      ["2026-03-01,Opening balance,500.00", "2026-03-31,Closing balance,500.00"],
      ["2026-03-01,a,-5.00", "2026-03-31,b,-6.00", ",Total,-11.00"],
    ]) {
      for (const lines of [
        [HEADER, ...summary, "", ...rows],
        [...rows, "", HEADER, ...summary],
      ]) {
        const readings = readAll(...lines).map(({ reading }) => reading);
        const choice = chooseReading(readings);
        const taken = choice.kind === "decided" ? readings[choice.reading]!.operations.length : choice.kind;
        expect(["open", 3]).toContain(taken);
      }
    }
  });

  it("ENG-02@engine FR 6: purchases in the shop «New Balance» do not become balances in silence", () => {
    const rows = ["2026-03-01;Rent;-10.00", "2026-03-02;NEW BALANCE;-120.00", "2026-03-03;Food;-7.00"];
    const { ledger } = readAll("Date;Payee;Amount", ...rows)[0]!;
    expect(ledger.counts).toMatchObject({ operation: 2, balance: 0, unrecognised: 1 });
    const only = readAll("Date;Payee;Amount", rows[1]!, rows[1]!);
    expect(chooseReading(only.map(({ reading }) => reading))).toEqual({ kind: "none", provenEmpty: false });
  });

  it("ENG-02@engine FR 6: a purchase in «New Balance» equal to the balance below zero is asked about", () => {
    const { ledger } = readAll(
      "Date;Payee;Amount",
      "2026-03-01;Previous balance;10.00",
      "2026-03-02;Food;-50.00",
      "2026-03-03;New Balance;-40.00",
    )[0]!;
    expect(ledger.counts).toMatchObject({ operation: 1, balance: 1, unrecognised: 1 });
  });

  it("ENG-02@engine FR 6: «New balance» that the running balance confirms is a balance", () => {
    const { ledger } = readAll(
      "Date;Payee;Amount",
      "2026-03-01;Previous balance;100.00",
      "2026-03-02;Food;-7.00",
      "2026-03-31;New balance;93.00",
    )[0]!;
    expect(ledger.counts).toMatchObject({ operation: 1, balance: 2, unrecognised: 0 });
    const more = readAll(
      "Date;Payee;Amount",
      "2026-03-01;Previous balance;100.00",
      "2026-03-02;Food;-7.00",
      "2026-03-31;New balance;93.00",
      "2026-04-02;Rent;-3.00",
      "2026-04-30;Closing balance;90.00",
    )[0]!;
    expect(more.reading.proven).toBe(true);
  });

  it.each(["TOTAL;-50.00", "Opening balance;500.00"])(
    "ENG-02@engine FR 4: rows under a dated «%s» do not take an older date",
    (record) => {
      const { ledger } = readAll(
        "Date;Payee;Amount",
        "2026-03-01;a;-20.00",
        `2026-03-05;${record}`,
        ";Bakery;-1.00",
        ";Fuel;-2.00",
      )[0]!;
      expect(ledger.records.slice(3).map(({ date }) => date)).not.toContain("2026-03-01");
    },
  );
});
