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
