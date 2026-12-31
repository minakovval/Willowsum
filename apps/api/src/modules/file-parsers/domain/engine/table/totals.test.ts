import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  findTables,
  layoutOf,
  splitTable,
  type RecordLedger,
  type TableRoles,
} from "../index.ts";
import { BALANCE_PHRASES, TOTAL_PHRASES } from "./figure-words.ts";
import { wordingOf } from "./totals.ts";

// Synthetic readers: ISO or day/month/year dates and plain decimals with a comma or a point.
const readDate: TableRoles["readDate"] = (cell) =>
  /^\d{4}-\d{2}-\d{2}$|^\d{2}[./]\d{2}[./]\d{4}$/.test(cell)
    ? { kind: "value", value: cell }
    : { kind: "unreadable" };
const readFigure: TableRoles["readFigure"] = (cell) => {
  const seen = cell.replace(",", ".");
  return /^[+-]?\d+(\.\d+)?$/.test(seen)
    ? { kind: "value", value: new Decimal(seen) }
    : { kind: "unreadable" };
};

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

/** Finds the tables of a file and reads all of them with the same roles. */
function read(lines: readonly string[], over: Partial<TableRoles> = {}): RecordLedger {
  const split = splitTable(lines.join("\n"));
  if (split.kind !== "split") throw new Error(split.reason);
  const records = split.candidates[0]!.records;
  const cells = records.map((record) => record.cells);
  return buildLedger(
    cells,
    findTables(cells).map((table) => layoutOf(table, roles(over))),
    records.map((record) => record.marks),
  );
}

const HEADER = "Date;Payee;Amount";
const BALANCED = "Date;Payee;Amount;Balance";
const withBalance = { balanceColumn: 3 } as const;
/** The records after the header, each as class, reason and marks. */
const body = (ledger: RecordLedger) =>
  ledger.records.slice(1).map((record) => [record.class, record.reason, record.marks.join()]);
const at = (ledger: RecordLedger, index: number) => ledger.records[index]!;
const values = (ledger: RecordLedger) => ledger.balances.map(({ value }) => value?.toFixed(2));

// ENG-06@engine FR 3: rows of one printed moment may be listed in another order than the balance column follows.
describe("ENG-06@engine FR 3: a wordless sum beside rows of one moment", () => {
  const moments = (...records: readonly number[]) =>
    new Map(records.map((record) => [record, "05.05 10:00"]));
  const lines = [
    BALANCED,
    "2026-05-01;Opening balance;;1000",
    "2026-05-02;Shop A;10;1010",
    "2026-05-03;Shop B;5;1015",
    "2026-05-05;Shop C;15;1015",
  ];
  const found = (given: ReadonlyMap<number, string>) =>
    at(read(lines, { ...withBalance, moments: given }), 4);

  it("ENG-06@engine FR 3: a record sharing its moment with a neighbour is no total by its balance", () => {
    expect(found(moments(3, 4))).toMatchObject({ class: "operation", marks: ["possible-total"] });
  });

  it("ENG-06@engine FR 3: without a moment, or beside another one, the total is still found", () => {
    expect(found(new Map())).toMatchObject({ class: "total" });
    expect(found(moments(4))).toMatchObject({ class: "total" });
    expect(found(new Map([...moments(3), [4, "06.05 10:00"]]))).toMatchObject({ class: "total" });
    expect(found(moments(2, 3))).toMatchObject({ class: "total" });
  });

  // From 1000: -5, +5, +10, -5 end at 1005; listed with the first row of time last, the last link still holds at 1010.
  const shuffled = [
    BALANCED,
    "2026-05-05;Shop A;-5;1005",
    "2026-05-05;Shop B;-5;995",
    "2026-05-05;Shop C;5;1000",
    "2026-05-05;Shop D;10;1010",
  ];
  const run = { ...withBalance, moments: moments(1, 2, 3, 4) };

  it("ENG-06@engine FR 3: the balance a shuffled run ends on proves no total after it", () => {
    const ledger = read([...shuffled, "2026-05-06;Shop E;5;1010"], run);
    expect(at(ledger, 5).class).toBe("operation");
    expect(at(ledger, 5).marks).toContain("possible-total");
  });

  it("ENG-06@engine FR 3: a link that holds after the run proves totals again", () => {
    const ledger = read(
      [...shuffled, "2026-05-06;Shop E;1;1011", "2026-05-07;Shop F;2;1013", "2026-05-08;Shop G;8;1013"],
      run,
    );
    expect(at(ledger, 7)).toMatchObject({ class: "total" });
  });

  it("ENG-06@engine FR 3: the balance a shuffled run ends on names no balance line by itself", () => {
    const ledger = read([...shuffled, "2026-05-06;New balance;1010;"], run);
    expect(at(ledger, 5).reason).toBe("balance-or-operation");
  });
});

describe("ENG-02@engine FR 6: words of balances and totals", () => {
  it("ENG-02@engine FR 6: the whole description must be the word-mark, a total may name direction, currency, period", () => {
    for (const text of [
      "Closing  Balance:",
      "ВХІДНИЙ ЗАЛИШОК",
      "Solde d'ouverture",
      "\u200ebalance brought forward",
    ]) {
      expect(wordingOf(text), text).toBe("balance");
    }
    for (const text of [
      "Разом",
      "Total debits:",
      "Всього витрати, грн",
      "Total money in March 2026",
      "Sub-total (EUR)",
    ]) {
      expect(wordingOf(text), text).toBe("total");
    }
    expect(wordingOf("Разом із друзями")).toBe("mentions-total");
    expect(wordingOf("TOTAL ENERGIES station")).toBe("mentions-total");
    expect(wordingOf("Totally Bakery")).toBe("other");
    expect(wordingOf("Closing balance fee")).toBe("other");
    expect(wordingOf("EUR 2026")).toBe("other");
    for (const text of BALANCE_PHRASES) expect(wordingOf(text), text).toBe("balance");
    for (const text of TOTAL_PHRASES) expect(wordingOf(text), text).toBe("total");
  });

  it("ENG-02@engine FR 6: a wordless sum is a total only when the printed balance fits without it", () => {
    const ledger = read(
      [BALANCED, "2026-03-01;a;-20;80", "2026-03-02;b;-30;50", "2026-03-03;;-50;50", "2026-03-04;c;-10;40"],
      withBalance,
    );
    expect(at(ledger, 3)).toMatchObject({ class: "total", reason: "sum-proven-by-balance", marks: [] });
    // The next printed balance proves it too.
    const later = read(
      [BALANCED, "2026-03-01;a;-20;80", "2026-03-02;b;-30;50", "2026-03-03;;-50;", "2026-03-04;c;-10;40"],
      withBalance,
    );
    expect(at(later, 3).class).toBe("total");
    // The balance fits with the record: it stays an operation with the mark.
    const real = read(
      [BALANCED, "2026-03-01;a;-20;80", "2026-03-02;b;-30;50", "2026-03-03;c;-50;0"],
      withBalance,
    );
    expect(at(real, 3)).toMatchObject({ class: "operation", marks: ["possible-total"] });
  });

  it("ENG-02@engine FR 6: a newest-first file does not prove a wordless total by its balance", () => {
    const ledger = read(
      [BALANCED, "2026-03-03;c;-10;40", "2026-03-02;b;-30;50", "2026-03-01;;-40;50"],
      withBalance,
    );
    expect(ledger.counts).toMatchObject({ operation: 3, total: 0 });
  });

  it("ENG-02@engine FR 6: a clean total matching one record is a marked operation, matching none fails its check", () => {
    const one = read([HEADER, "2026-03-01;a;-7", "2026-03-02;b;-8", "2026-03-02;c;+3", ";Total;3"]);
    expect(at(one, 4).marks).toEqual(["possible-total"]);
    expect(at(one, 4).class).not.toBe("total");
    const none = read([HEADER, "2026-03-01;a;-0.10", "2026-03-02;b;-0.20", ";Total;-0.31"]);
    expect(at(none, 3)).toMatchObject({ class: "unrecognised", reason: "total-does-not-match" });
    expect(none.failedChecks).toEqual([3]);
    const exact = read([HEADER, "2026-03-01;a;-0.10", "2026-03-02;b;-0.20", ";Total;0.30"]);
    expect(at(exact, 3).class).toBe("total");
  });

  it.each([
    ["oldest first", ["2026-03-01;a;-20;80", "2026-03-02;b;-25;55", "2026-03-03;TOTAL;-45;10"]],
    ["newest first", ["2026-03-03;a;-20;80", "2026-03-02;b;-25;100", "2026-03-01;TOTAL;-45;125"]],
    ["next balance", ["2026-03-01;a;-20;80", "2026-03-02;b;-25;55", ";TOTAL;-45;", "2026-03-04;c;-4;6"]],
  ])("ENG-02@engine FR 6: a «Total» the printed balances count as an operation is asked: %s", (_, rows) => {
    const ledger = read([BALANCED, ...rows], withBalance);
    expect(at(ledger, 3)).toMatchObject({ class: "unrecognised", reason: "total-or-operation" });
  });

  it("ENG-02@engine FR 6: balances that fit with the record when read upwards prove no wordless total", () => {
    const ledger = read([
      HEADER,
      "2026-03-31;Closing balance;100",
      "2026-03-04;a;-10",
      "2026-03-03;b;-10",
      "2026-03-02;c;-20",
      "2026-03-01;d;30",
      "2026-03-01;Opening balance;110",
    ]);
    expect(at(ledger, 4)).toMatchObject({ class: "operation", marks: ["possible-total"] });
  });

  it("ENG-02@engine FR 6: a balance word that is also a shop is asked, and no empty period is claimed", () => {
    const ledger = read([HEADER, "2026-03-02;New Balance;-89.90"]);
    expect(at(ledger, 1)).toMatchObject({ class: "unrecognised", reason: "balance-or-operation" });
    expect(ledger.openChoices).toEqual([{ record: 1, variants: ["balance", "operation"] }]);
    expect(ledger.noOperations).toBe(false);
  });

  it("ENG-02@engine FR 4: a dated balance is the nearest date above", () => {
    const ledger = read([HEADER, "2026-03-01;a;-1", "2026-03-02;Opening balance;99", ";b;-5", ";c;-7"]);
    expect(ledger.records.slice(3).map(({ date }) => date)).toEqual(["2026-03-02", "2026-03-02"]);
  });

  it("ENG-02@engine FR 6: a «Total» that is an operation counts in the sums after it", () => {
    const ledger = read([HEADER, "2026-03-01;a;-1", "2026-03-01;Total;-1", "2026-03-01;b;-5", ";x;-7"]);
    expect(at(ledger, 4).marks).toContain("possible-total");
  });

  it("ENG-02@engine FR 6: the next total counts from the previous one; found totals are not undated operations", () => {
    const ledger = read([
      HEADER,
      "2026-03-01;a;-1",
      "2026-03-01;b;-2",
      ";Total;-3",
      "2026-03-02;c;-4",
      "2026-03-02;d;-5",
      ";Total;-9",
      ";Bakery;-6",
    ]);
    expect(ledger.counts).toMatchObject({ total: 2, operation: 4 });
    // One undated operation only: the two totals do not count for FR 4.
    expect(at(ledger, 7)).toMatchObject({ class: "unrecognised", reason: "too-few-undated-records" });
  });
});

describe("ENG-02@engine: acceptance and edge cases of balances and totals", () => {
  it("ENG-02@engine AC2: 7 intro lines, 2 header lines, 40 operations and 2 totals", () => {
    const intro = ["Виписка", "Банк Приклад", "Клієнт Тест", "Рахунок", "Валюта", "Період", "Дата друку"];
    const operations = Array.from({ length: 40 }, (_, i) => {
      const date = `2026-03-${String((i % 28) + 1).padStart(2, "0")}`;
      return i % 2 === 0 ? `${date};Shop ${i};10.00;` : `${date};Pay ${i};;25.00`;
    });
    const out = (cell: string, column: number) => {
      const read = readFigure(cell, column);
      return column === 2 && read.kind === "value" ? { ...read, value: read.value.abs().negated() } : read;
    };
    const ledger = read(
      [
        ...intro,
        "Дата;Опис;Витрати;Надходження",
        "операції;;грн;грн",
        ...operations,
        ";Разом;200.00;",
        ";Разом;;500.00",
      ],
      { amountColumns: [2, 3], readFigure: out },
    );
    expect(ledger.counts).toMatchObject({ intro: 7, header: 2, operation: 40, total: 2, unrecognised: 0 });
    expect(ledger.failedChecks).toEqual([]);
  });

  it("ENG-02@engine AC5: only opening and closing 500,00 is a result without operations", () => {
    const ledger = read([
      "Date;Description;Amount",
      "01.03.2026;Opening balance;500,00",
      "31.03.2026;Closing balance;500,00",
    ]);
    expect(ledger.noOperations).toBe(true);
    expect(ledger.counts).toMatchObject({ operation: 0, balance: 2 });
    expect(values(ledger)).toEqual(["500.00", "500.00"]);
  });

  it("ENG-02@engine edge case 2: «Разом із друзями» with a date and an amount is an operation", () => {
    const ledger = read([HEADER, "2026-03-01;Shop;-10", "2026-03-02;Разом із друзями;-45"]);
    expect(at(ledger, 2)).toMatchObject({ class: "operation", marks: [] });
  });

  it("ENG-02@engine edge case 5: the third of -45,10, -54,90 and -100,00 is a marked operation", () => {
    const ledger = read([HEADER, "2026-03-01;a;-45,10", "2026-03-02;b;-54,90", "2026-03-03;c;-100,00"]);
    expect(body(ledger)).toEqual([
      ["operation", "date-and-amount", ""],
      ["operation", "date-and-amount", ""],
      ["operation", "date-and-amount", "possible-total"],
    ]);
  });

  it("ENG-02@engine edge case 7: brought and carried forward are balances, two operations between", () => {
    const ledger = read([
      "Date;Description;Amount",
      "01.03.2026;Balance brought forward;1000,00",
      "10.03.2026;Rent;-500,00",
      "20.03.2026;Food;-40,00",
      "31.03.2026;Balance carried forward;460,00",
    ]);
    expect(ledger.counts).toMatchObject({ operation: 2, balance: 2 });
    expect(values(ledger)).toEqual(["1000.00", "460.00"]);
    expect(ledger.noOperations).toBe(false);
  });

  it("ENG-02@engine edge case 8: «TOTAL ENERGIES station» under a day's date is an operation with that date", () => {
    const ledger = read([HEADER, "2026-03-01;Fuel;-12", ";Bakery;-4,20", ";TOTAL ENERGIES station;-45,00"]);
    for (const record of ledger.records.slice(2)) {
      expect(record).toMatchObject({
        class: "operation",
        date: "2026-03-01",
        marks: ["date-from-row-above"],
      });
    }
  });

  it("ENG-02@engine edge case 10: a dated «Total» at the end is asked; after «yes» 2 operations", () => {
    const lines = [HEADER, "30/03/2026;a;-100,00", "31/03/2026;b;-50,00", "31/03/2026;Total;-150,00"];
    const ledger = read(lines);
    expect(at(ledger, 3)).toMatchObject({ class: "unrecognised", reason: "total-or-operation" });
    expect(ledger.openChoices).toEqual([{ record: 3, variants: ["total", "operation"] }]);
    expect(ledger.failedChecks).toEqual([]);
    const answered = read(lines, { totalRecords: new Set([3]) });
    expect(answered.counts).toMatchObject({ operation: 2, total: 1, unrecognised: 0 });
    expect(answered.openChoices).toEqual([]);
    // With a balance column and nothing after it, the date changes nothing.
    const balanced = read(
      [BALANCED, "30/03/2026;a;-100;9000.00", "31/03/2026;b;-50;8500.00", "31/03/2026;Total;-150;"],
      withBalance,
    );
    expect(at(balanced, 3).class).toBe("total");
  });

  it("ENG-02@engine edge case 11: the wrong «Total debits» fails, no operation goes unmarked", () => {
    const ledger = read(
      [
        "Date;Description;Debit;Credit",
        "2026-03-01;Shop;-100,00;",
        "2026-03-02;Salary;;+2000,00",
        ";Total debits;150,00;",
        ";Total credits;;2000,00",
      ],
      { amountColumns: [2, 3] },
    );
    expect(at(ledger, 3)).toMatchObject({ class: "unrecognised", reason: "total-does-not-match" });
    expect(ledger.failedChecks).toEqual([3]);
    expect(at(ledger, 4).marks).toEqual(["possible-total"]);
    expect(ledger.counts.operation).toBe(2);
  });

  it("ENG-02@engine edge case 12: «TOTAL ENERGIES station» equal to the row above is one of 3 operations, marked", () => {
    const ledger = read([
      HEADER,
      "01.03.2026;Fuel;-45,00",
      ";TOTAL ENERGIES station;-45,00",
      ";Bakery;-4,20",
    ]);
    expect(ledger.counts.operation).toBe(3);
    expect(at(ledger, 2).marks).toEqual(["date-from-row-above", "possible-total"]);
    expect(at(ledger, 3).marks).toEqual(["date-from-row-above"]);
  });

  it("ENG-02@engine edge case 14: unknown carry words leave the first and last marked as possible balances", () => {
    const ledger = read([
      HEADER,
      "2026-03-01;Zzyzx forta;1000,00",
      "2026-03-10;Rent;-500,00",
      "2026-03-20;Food;-40,00",
      "2026-03-31;Zzyzx forta;460,00",
    ]);
    expect(at(ledger, 1).marks).toContain("possible-balance");
    expect(at(ledger, 4).marks).toContain("possible-balance");
    expect([at(ledger, 2), at(ledger, 3)].flatMap((record) => record.marks)).toEqual([]);
  });

  it("ENG-02@engine FR 11: one record between is not enough, and a balance word needs no guess", () => {
    const short = read([HEADER, "2026-03-01;x;100", "2026-03-02;y;-40", "2026-03-03;x;60"]);
    expect(short.records.flatMap((record) => record.marks)).not.toContain("possible-balance");
    const worded = read([
      HEADER,
      "2026-03-01;Opening balance;100",
      "2026-03-02;a;-1",
      "2026-03-02;b;-2",
      "2026-03-03;x;97",
    ]);
    expect(worded.records.flatMap((record) => record.marks)).not.toContain("possible-balance");
  });

  it("ENG-02@engine edge case 16: a dated «TOTAL» with operations after it is shown and asked", () => {
    const ledger = read([
      HEADER,
      "01/03/2026;Boulangerie;-20,00",
      "02/03/2026;Café;-25,00",
      "03/03/2026;TOTAL;-45,00",
      "04/03/2026;Marché;-8,00",
      ";a;-1,00",
      ";b;-2,00",
    ]);
    expect(at(ledger, 3)).toMatchObject({ class: "unrecognised", reason: "total-or-operation" });
    expect(ledger.openChoices).toEqual([{ record: 3, variants: ["total", "operation"] }]);
    expect(at(ledger, 5).date).toBe("04/03/2026");
  });

  it("ENG-02@engine FR 4: a record that may be an operation passes no older date down past itself", () => {
    const ledger = read([
      HEADER,
      "01/03/2026;a;-20",
      "02/03/2026;b;-25",
      "03/03/2026;TOTAL;-45",
      ";c;-1",
      ";d;-2",
    ]);
    expect(ledger.records.slice(4).map((record) => record.reason)).toEqual([
      "no-date-above",
      "no-date-above",
    ]);
  });

  it("ENG-02@engine FR 10: balances in the balance column, or with two different figures", () => {
    const column = read([BALANCED, ";Opening balance;;500", ";Closing balance;;500"], withBalance);
    expect(column.noOperations).toBe(true);
    expect(values(column)).toEqual(["500.00", "500.00"]);
    const two = read([BALANCED, ";Opening balance;;500", ";Closing balance;-5;500"], withBalance);
    expect(at(two, 2)).toMatchObject({ class: "unrecognised", reason: "balance-two-values" });
    expect(two.noOperations).toBe(false);
  });
});
