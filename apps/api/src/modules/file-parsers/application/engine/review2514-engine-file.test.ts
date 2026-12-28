// Leftovers of #2514 about tables and totals, through the whole-file reading. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile, uncheckedOf } from "./read-engine-file.ts";
import type { EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const read = (lines: readonly string[]): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, {}, zlibUnzip);
/** The records the person is told about: not placed, or listed as not read. */
const told = (reading: EngineReading): number[] =>
  [
    ...reading.unplaced,
    ...reading.report.filter((line) => line.class === "unrecognised").map((line) => line.record),
  ].sort((a, b) => a - b);

/** The reading once the person has taken the first offered reading of the columns. */
const answered = (lines: readonly string[]) => {
  const bytes = new TextEncoder().encode(lines.join("\n"));
  const [question] = read(lines).open;
  return readEngineFile(bytes, INPUT, question?.variants[0]?.answers ?? {}, zlibUnzip);
};

const BELOW = [
  "",
  "Date;Description;Amount",
  "2026-03-04;Shop A;-1.00",
  "2026-03-05;Shop B;-2.00",
  "2026-03-06;Shop C;-3.00",
];

describe("ENG-02 a first table is never lost without a mark", () => {
  it.each([
    ["without a date, amounts with cents", ["Name;Amount", "Rent;-500.00", "Food;-20.00"]],
    ["without a date, whole amounts of one digit", ["Name;Amount", "Rent;5", "Food;7"]],
    ["without a date, whole amounts that look like years", ["Name;Amount", "Rent;2000", "Food;2010"]],
    ["with one row whose date the search does not know", ["Date;Description;Amount", "Mar 3;Shop;-10.00"]],
  ])("ENG-02@engine FR 4: %s", (_, head) => {
    const reading = read([...head, ...BELOW]);
    expect(told(reading)).toEqual(expect.arrayContaining(head.slice(1).map((_line, at) => at + 1)));
    expect(reading.review || reading.open.some(({ blocks }) => blocks)).toBe(true);
  });

  it("ENG-02@engine FR 4: one numbered line of the intro is no lost row", () => {
    expect(told(read(["Statement", "Page;1", ...BELOW])).filter((record) => record < 2)).toEqual([]);
  });
});

describe("ENG-02 a row of another delimiter with a date and an amount only", () => {
  // Money of both signs: the columns are read with no question, so the report shows every line.
  const rows = [BELOW[1]!, "2026-03-04;Shop A;-1.00", "2026-03-05;Pay;2.00", "2026-03-06;Shop C;-3.00"];
  const toldOfLast = (line: string) => told(answered([...rows, "", line])).filter((record) => record === 5);

  it.each([
    ["two parts", "2026-03-07,5"],
    ["a long text between them", `2026-03-07,${"word ".repeat(300)},5`],
  ])("ENG-02@engine FR 4: %s", (_, line) => {
    expect(toldOfLast(line)).toEqual([5]);
  });

  it.each(["5 March, 2026", "2026-03-07, 14:05"])(
    "ENG-02@engine FR 4: «%s», a date with its year or with a time, is no such row",
    (line) => {
      expect(toldOfLast(line)).toEqual([]);
    },
  );
});

describe("ENG-02 the oldest row of a proven reading", () => {
  const rows = ["13.05.2026;A;-10.00;990.00", "14.05.2026;B;-5.00;985.00", "15.05.2026;C;100.00;1085.00"];
  const HEADER = "Date;Description;Amount;Balance";

  it("ENG-02@engine FR 2: no printed balance before it checks it", () => {
    expect(uncheckedOf(answered([HEADER, ...rows]))).toEqual([1]);
    expect(uncheckedOf(answered(["Opening balance;;;1000.00", HEADER, ...rows]))).toEqual([]);
  });
});
