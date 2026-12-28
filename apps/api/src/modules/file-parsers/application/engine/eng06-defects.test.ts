// General rules of the search and of the direction, each found by a file the earlier reader once got wrong: no silent
// wrong amount or sign, and a question offers the truth (ENG-06@engine FR 1, FR 3). Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineReading } from "./types.ts";

const read = (lines: readonly string[], answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-11-01", account: { id: "acc-1", currency: "EUR", holds: "money" } },
    answers,
    zlibUnzip,
  );
const asked = (reading: EngineReading) => reading.open.filter(({ blocks }) => blocks);
const amounts = (reading: EngineReading) =>
  reading.tables.flatMap((table) => table.operations).map(({ amount }) => amount);

/** Every reading a person can reach by taking offered variants. */
function reachable(lines: readonly string[], answers: EngineAnswers = {}, depth = 0): (string | null)[][] {
  const reading = read(lines, answers);
  const next = asked(reading).find(({ variants }) => variants.length > 0);
  if (!next || depth > 3) return [amounts(reading)];
  return next.variants.flatMap((variant) => {
    const tables = { ...answers.tables };
    for (const [key, value] of Object.entries(variant.answers.tables ?? {}))
      tables[Number(key)] = { ...tables[Number(key)], ...value };
    return reachable(lines, { ...answers, ...variant.answers, tables }, depth + 1);
  });
}

describe("what the columns of a table hold", () => {
  it("ENG-06@engine FR 1: rows that print totals after the operations do not hide a pair of columns", () => {
    const lines = [
      "Date;Description;Debit;Credit;Balance",
      "13.03.2026;Kiosk;40.00;;960.00",
      "14.03.2026;Refund;;300.00;1260.00",
      "15.03.2026;Bakery;25.00;;1235.00",
      "Total turnover;;65.00;300.00;",
      "Closing balance;;;;1235.00",
    ];
    expect(reachable(lines)).toContainEqual(["-40", "300", "-25"]);
  });

  it("ENG-06@engine FR 1: a debit and a credit column are read where one row fills both", () => {
    const lines = [
      "Date,Description,Debit Amount,Credit Amount",
      "03/13/2026,Kiosk,210.00,0.00",
      "03/14/2026,Deposit,0.00,900.00",
      "03/15/2026,Adjustment,11.00,27.00",
    ];
    expect(reachable(lines)).toContainEqual(["-210", "900", null]);
  });

  it("ENG-06@engine FR 1: a second header and a section title do not outweigh a column of figures", () => {
    const lines = [
      "Booked;Value date;Description;Credit;Debit;Details",
      "13.03.26;13.03.26;Salary;700.00;;Text",
      "15.03.26;15.03.26;Rent;;-52.10;Text",
      ";;;;;",
      ";;;Waiting rows;;",
      ";;;;;",
      ";Date;Description;Credit;Debit;Details",
      ";17.03.26;Kiosk;;-15.00;Text",
    ];
    expect(reachable(lines).some((list) => list[0] === "700" && list[1] === "-52.1")).toBe(true);
  });

  it("ENG-06@engine FR 1: words for a waiting row do not stop a column from being one of amounts", () => {
    const lines = [
      "Date,Category,Original amount,Original currency,Amount,Currency",
      "2026-03-13,Food,-12.00,CAD,pending,USD",
      "2026-03-14,Food,-9.00,CAD,-7.25,USD",
      "2026-03-15,Fuel,-30.00,CAD,pending,USD",
      "2026-03-16,Fuel,-30.00,CAD,-7.25,USD",
    ];
    expect(reachable(lines).some((list) => list.filter((amount) => amount === "-7.25").length === 2)).toBe(
      true,
    );
  });
});

/** An account below zero that prints its balances and amounts as sizes: true amounts in cents. */
const MOVES = [-1000, -500, 10_000, -2000, -700, 1500, -300, -800];
const inRed = (out: string, into: string, start = -200_000) => {
  let balance = start;
  return [
    "Date;Description;Amount;Kind;Balance",
    ...MOVES.map((cents, at) => {
      balance += cents;
      const size = (value: number) => (Math.abs(value) / 100).toFixed(2);
      return `${13 + at}.03.2026;Row ${at};${size(cents)};${cents < 0 ? out : into};${size(balance)}`;
    }),
  ];
};
const TRUTH = MOVES.map((cents) => String(cents / 100));

describe("marks nobody reads beside unsigned balances", () => {
  it.each([
    ["Дт", "Кт"],
    ["Dt", "Ct"],
    ["W", "D"],
    ["DBIT", "CRDT"],
    ["Withdrawal", "Deposit"],
    ["Витрата", "надходження"],
  ])("ENG-06@engine FR 3: %s and %s are one question for the whole table", (out, into) => {
    const before = read(inRed(out, into));
    expect(asked(before).map(({ field }) => field)).toEqual(["direction"]);
    expect(amounts(before)).toEqual(MOVES.map(() => null));
    expect(
      asked(before)[0]!.variants.map(({ answers }) => amounts(read(inRed(out, into), answers))),
    ).toContainEqual(TRUTH);
  });

  it("ENG-06@engine FR 3: two texts that do not split the rows as the balances do add no question", () => {
    let balance = 1000;
    const rows = MOVES.map((cents, at) => {
      balance += cents / 100;
      const state = at % 2 ? "Booked" : "Online";
      return [`${13 + at}.03.2026`, `Row ${at}`, Math.abs(cents / 100).toFixed(2), state, balance.toFixed(2)];
    });
    const file = (columns: readonly number[]) =>
      ["Date;Description;Amount;State;Balance".split(";"), ...rows].map((cells) =>
        columns.map((column) => cells[column]).join(";"),
      );
    const [beside, alone] = [read(file([0, 1, 2, 3, 4])), read(file([0, 1, 2, 4]))];
    expect(asked(beside).map(({ field }) => field)).toEqual(asked(alone).map(({ field }) => field));
    expect(amounts(beside)).toEqual(amounts(alone));
  });
});

/** Words that speak against the printed sign, on rows with no balance: only the row's own answer gives its side. */
const AGAINST = [
  "Date,Description,Kind,Amount",
  "13.03.2026,Kiosk,Debit,12.40",
  "14.03.2026,Bakery,Debit,7.10",
  "15.03.2026,Refund,Credit,-30.00",
  "16.03.2026,Return,Credit,-4.00",
];

interface Path {
  readonly end: EngineReading;
  /** The rows whose side was asked on the way. */
  readonly rows: readonly number[];
  readonly steps: number;
}

/** Every path of offered variants to a reading that offers no more, each row's question checked on the way. */
function paths(
  lines: readonly string[],
  answers: EngineAnswers = {},
  rows: number[] = [],
  steps = 0,
): Path[] {
  const reading = read(lines, answers);
  const next = asked(reading).find(({ variants }) => variants.length > 0);
  if (!next) return [{ end: reading, rows, steps }];
  expect(steps).toBeLessThan(lines.length);
  return next.variants.flatMap((variant) => {
    const tables = { ...answers.tables };
    for (const [key, value] of Object.entries(variant.answers.tables ?? {}))
      tables[Number(key)] = { ...tables[Number(key)], ...value };
    const given = Object.values(variant.answers.tables ?? {}).flatMap(({ direction }) => direction ?? []);
    const last = given.at(-1);
    const row = next.field === "direction" && last?.field === "row" ? [last.row] : [];
    if (row.length) expect(next.example).toBe(row[0]);
    return paths(lines, { ...answers, ...variant.answers, tables }, [...rows, ...row], steps + 1);
  });
}

describe("a side asked by row where no balance is printed", () => {
  it("ENG-06@engine FR 3: the true sides are reachable, each open row is asked once, in bounded steps", () => {
    const all = paths(AGAINST);
    const truth = all.find(({ end }) => amounts(end).join() === "-12.4,-7.1,30,4");
    expect(truth).toBeDefined();
    // One question for the amount, then one for each of the two rows that speak against their word.
    expect(truth!.steps).toBe(3);
    expect(new Set(truth!.rows).size).toBe(2);
    for (const { end, rows, steps } of all) {
      expect(asked(end)).toEqual([]);
      expect(steps).toBe(3);
      expect(new Set(rows).size).toBe(rows.length);
    }
  });
});
