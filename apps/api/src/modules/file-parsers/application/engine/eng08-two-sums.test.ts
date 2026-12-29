// ENG-08@engine AC 20, ENG-07@engine FR 9: a table with a column of sums per account is not split by columns, so a row
// with money in two of them asks for a look. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const read = (lines: readonly string[], answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);

/** Every question answered by its first variant; several accounts answered «one». */
function answered(lines: readonly string[]): EngineReading {
  let answers: EngineAnswers = { accounts: { split: "one" } };
  const asked = new Set<string>();
  for (;;) {
    const reading = read(lines, answers);
    const next = reading.open.find(
      (f) => f.table !== null && f.variants.length > 0 && !asked.has(`${f.table}:${f.field}`),
    );
    if (!next) return reading;
    asked.add(`${next.table}:${next.field}`);
    const tables = { ...answers.tables };
    for (const [at, more] of Object.entries(next.variants[0]!.answers.tables ?? {})) {
      tables[at] = { ...tables[at], ...more };
    }
    answers = { ...answers, tables };
  }
}

const table = (header: string, rows: readonly string[]): string[] => [
  header,
  ...rows.map((row, at) => `${13 + at}.05.2026;Shop ${at};${row}`),
];
const operations = (reading: EngineReading) => reading.tables.flatMap((one) => one.operations);

describe("ENG-08@engine AC 20: money in two columns that may each be an account's", () => {
  it("ENG-08@engine AC 20: the sums not taken are not silent — every such row is unplaced and named", () => {
    const reading = answered(
      table("Date;Text;Cash;Card", ["-10.00;-1.00", "-20.00;-2.00", "-30.00;-3.00", "100.00;4.00"]),
    );
    expect(operations(reading).map((o) => [o.record, o.amount])).toEqual([
      [1, "-10"],
      [2, "-20"],
      [3, "-30"],
      [4, "100"],
    ]);
    expect(reading.unplaced).toEqual([1, 2, 3, 4]);
    expect(reading.review).toBe(true);
    expect(engineChecksOf(reading, true).review).toEqual({ reason: "unrecognised", rows: [2, 3, 4, 5] });
  });

  it.each([
    [
      "one sum in the whole second column",
      "Cash;Card",
      ["-10.00;", "-20.00;-500.00", "-30.00;", "-40.00;"],
      [2],
    ],
    ["whole numbers", "Mono;Privat", ["-10;-1", "-20;", "-30;-3", "100;4"], [1, 3, 4]],
    ["thousands and a currency", "Main;Savings", ["-10;", "-20;-1 200 UAH", "-30;", "100;"], [2]],
    [
      "a sum of six digits",
      "Mono;Privat",
      ["-10.00;-1.00", "-20.00;-2.00", "-30.00;", "100.00;150000.00"],
      [1, 2, 4],
    ],
    ["a currency word", "Mono;Privat", ["-10.00;", "-20.00;-500 грн", "-30.00;-3,50 zł", "100.00;"], [2, 3]],
    [
      "a currency first",
      "Mono;Privat",
      ["-10.00;", "-20.00;USD -500.00", "-30.00;$-3.00", "100.00;"],
      [2, 3],
    ],
    ["a mark of no value", "Mono;Privat", ["-10.00;n/a", "-20.00;-500.00", "-30.00;", "100.00;"], [2]],
  ])("ENG-08@engine AC 20: %s — the sum not taken is named", (_, columns, rows, unplaced) => {
    const reading = answered(table(`Date;Text;${columns}`, rows));
    expect(operations(reading)).toHaveLength(4);
    expect(reading.unplaced).toEqual(unplaced);
    expect(engineChecksOf(reading, true).review).toEqual({
      reason: "unrecognised",
      rows: unplaced.map((record) => record + 1),
    });
  });

  it.each([
    ["whole numbers beside a known sum", "Amount;Branch", ["-10.00;1", "-20.00;2", "-30.00;3", "100.00;4"]],
    ["numbers of a kind", "Mono;Shop no", ["-10.00;1", "-20.00;2", "-30.00;3", "100.00;4"]],
    ["codes with zeros", "Mono;Branch", ["-10.00;0012", "-20.00;0013", "-30.00;0012", "100.00;0015"]],
    ["codes of shops", "Spend;MCC", ["-10.00;5411", "-20.00;5812", "-30.00;5411", "100.00;6012"]],
    ["long numbers", "Mono;Receipt", ["-10.00;4000000001", "-20.00;4000000002", "-30.00;", "100.00;"]],
    ["remarks with one number", "Mono;Remark", ["-10.00;lunch", "-20.00;5", "-30.00;taxi", "100.00;gift"]],
    ["a balance under an unknown name", "Mono;Left", ["-10;990", "-20;970", "-30;940", "100;1040"]],
  ])("ENG-08@engine AC 20: %s — no look for it", (_, columns, rows) => {
    const reading = answered(table(`Date;Text;${columns}`, rows));
    expect(operations(reading)).toHaveLength(4);
    expect(reading.unplaced).toEqual([]);
  });

  it("ENG-08@engine AC 20: one remark among the sums of a column does not hide them", () => {
    const rows = Array.from({ length: 12 }, (_, at) => `-${at + 1}.00;${at === 0 ? "asked" : `-${at}.50`}`);
    expect(answered(table("Date;Text;Mono;Privat", rows)).unplaced).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });

  it("ENG-08@engine AC 20: two columns of accounts beside a column of the sum — their rows are named", () => {
    const reading = answered(
      table("Date;Text;Amount;Cash;Card", [
        "-11.00;-10.00;-1.00",
        "-22.00;-20.00;-2.00",
        "-30.00;-30.00;",
        "104.00;100.00;4.00",
      ]),
    );
    expect(operations(reading).map((o) => o.amount)).toEqual(["-11", "-22", "-30", "104"]);
    expect(reading.unplaced).toEqual([1, 2, 4]);
  });

  it("ENG-08@engine AC 20: a zero or an empty cell beside the sum is no second sum", () => {
    const reading = answered(
      table("Date;Text;Cash;Card", ["-10.00;0.00", "-20.00;-2.00", "-30.00;", "100.00;4.00"]),
    );
    expect(reading.unplaced).toEqual([2, 4]);
  });

  it.each([
    ["debit and credit", "Date;Text;Debit;Credit", ["10.00;1.00", "20.00;2.00", "30.00;3.00", ";4.00"]],
    ["a fee", "Date;Text;Amount;Fee", ["-10.00;1.00", "-20.00;2.00", "-30.00;3.00", "100.00;4.00"]],
    [
      "a running balance",
      "Date;Text;Amount;Balance",
      ["-10.00;990.00", "-20.00;970.00", "-30.00;940.00", "100.00;1040.00"],
    ],
    [
      "an amount in a second currency",
      "Date;Text;Amount;Currency;Amount EUR",
      ["-410.00;UAH;-10.00", "-820.00;UAH;-20.00", "-1230.00;UAH;-30.00", "4100.00;UAH;100.00"],
    ],
  ])("ENG-08@engine AC 20: %s — no row is unplaced for it", (_, header, rows) => {
    const reading = answered(table(header, rows));
    expect(operations(reading).length).toBeGreaterThan(0);
    expect(reading.unplaced).toEqual([]);
  });
});
