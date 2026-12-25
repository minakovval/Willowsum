// ENG-04@engine FR 4, AC 5, AC 6, edge case 8: the date of every record comes from the main column the person chose.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { buildLedger, type TableLayout } from "../index.ts";
import {
  answerDateOrder,
  answerPrimaryDate,
  answerYear,
  dateQuestion,
  dateReader,
  decideDates,
  mainDates,
  type DateDecision,
  type DateRole,
  yearQuestion,
} from "./column.ts";

const UPLOADED = "2026-12-25";
const decide = (columns: readonly (readonly string[])[], roles: readonly DateRole[] = []) =>
  decideDates({
    columns: columns.map((cells, i) => (roles[i] ? { cells, role: roles[i] } : { cells })),
    uploadedOn: UPLOADED,
  });

const two = (n: number) => String(n).padStart(2, "0");
/** Twenty invented ISO dates of March 2026, `lag` days later in every row but each fourth. */
const march = (lag: number) =>
  Array.from({ length: 20 }, (_, row) => `2026-03-${two(row + 1 + (row % 4 === 0 ? 0 : lag))}`);

describe("the main date of a record", () => {
  it("ENG-04@engine FR 4: nothing is read before the main column is chosen, then every row takes it", () => {
    const right = march(2);
    const offered = march(0);
    const decision = decide([right, offered], ["posting", "operation"]);
    // The first variant of the question is the wrong one for this file.
    expect(decision.primary).toMatchObject({ value: null, basis: "open", alive: ["1", "0"] });
    expect(mainDates(decision)).toBeNull();
    const read = mainDates(answerPrimaryDate(decision, 0))!;
    expect(read).toEqual({ column: 0, dates: right });
    const differing = right.flatMap((date, row) => (date === offered[row] ? [] : [row]));
    expect(differing).toHaveLength(15);
    for (const row of differing) expect(read.dates[row]).not.toBe(offered[row]);
  });

  it("ENG-04@engine FR 4: without roles each answer about two or three columns gives that column", () => {
    for (const columns of [
      [march(0), march(2)],
      [march(0), march(2), march(5)],
    ]) {
      const decision = decide(columns);
      expect(mainDates(decision)).toBeNull();
      columns.forEach((cells, column) => {
        expect(mainDates(answerPrimaryDate(decision, column))).toEqual({ column, dates: cells });
      });
    }
  });

  it("ENG-04@engine FR 4: equal columns and a single column are read without a question, none is not", () => {
    for (const columns of [[march(1), march(1)], [march(1)]]) {
      expect(mainDates(decide(columns))).toEqual({ column: 0, dates: march(1) });
    }
    expect(mainDates(decide([]))).toBeNull();
  });

  it("ENG-04@engine FR 4: an open order of the main column reads nothing until it is answered", () => {
    const open = ["03/04/2026", "05/06/2026"];
    const other = ["04/05/2026", "06/07/2026"];
    const chosen = answerPrimaryDate(decide([open, other]), 1);
    expect(chosen.primary).toMatchObject({ value: "1", basis: "person" });
    expect(mainDates(chosen)).toBeNull();
    expect(mainDates(answerDateOrder(chosen, "dmy"))).toEqual({
      column: 1,
      dates: ["2026-05-04", "2026-07-06"],
    });
    expect(mainDates(answerDateOrder(chosen, "mdy"))?.dates).toEqual(["2026-04-05", "2026-06-07"]);
    // Only the order of the main column counts.
    const proven = decide([open, ["2026-09-05", "2026-10-07"]]);
    expect(mainDates(answerPrimaryDate(proven, 0))).toBeNull();
    expect(mainDates(answerPrimaryDate(proven, 1))?.dates).toEqual(["2026-09-05", "2026-10-07"]);
  });

  it("ENG-04@engine FR 4: the chosen main column stays through the answers about order and year", () => {
    const decision = decide([
      ["03/04", "05/06"],
      ["04/05", "06/07"],
    ]);
    const steps = {
      primary: (d: DateDecision) => answerPrimaryDate(d, 1),
      order: (d: DateDecision) => answerDateOrder(d, "dmy"),
      year: (d: DateDecision) => answerYear(d, 2025),
    };
    const sequences = [
      ["primary", "order", "year"],
      ["primary", "year", "order"],
      ["order", "primary", "year"],
      ["order", "year", "primary"],
      ["year", "primary", "order"],
      ["year", "order", "primary"],
    ] as const;
    for (const sequence of sequences) {
      const answered = sequence.reduce((d, step) => steps[step](d), decision);
      expect(mainDates(answered)).toEqual({ column: 1, dates: ["2025-05-04", "2025-07-06"] });
    }
  });

  it("ENG-04@engine FR 4: an empty or unreadable cell of the main column takes no date from another", () => {
    const main = ["2026-03-01", "", "next week", "2026-02-30"];
    const other = ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
    expect(mainDates(answerPrimaryDate(decide([main, other]), 0))).toEqual({
      column: 0,
      dates: ["2026-03-01", null, null, null, null],
    });
  });

  it("ENG-04@engine FR 4, FR 7: a main column that contradicts itself dates only its certain rows and asks for a look", () => {
    const main = ["13/01/2026", "01/14/2026", "02/03/2026"];
    const decision = decide([main, ["2026-01-15", "2026-01-16", "2026-03-04"]]);
    expect(mainDates(decision)).toBeNull();
    const chosen = answerPrimaryDate(decision, 0);
    const read = mainDates(chosen)!;
    expect(read).toEqual({ column: 0, dates: ["2026-01-13", "2026-01-14", null] });
    expect(chosen.columns[read.column]!.review).toBe(true);
  });

  it("ENG-04@engine FR 4, FR 5: a row whose year is open has no main date and the year is asked", () => {
    const decision = decide([["13/04", "14/04/2026"]]);
    expect(mainDates(decision)).toEqual({ column: 0, dates: [null, "2026-04-14"] });
    expect(yearQuestion(decision)?.columns).toEqual([0]);
    const answered = answerYear(decision, 2025);
    expect(mainDates(answered)?.dates).toEqual(["2025-04-13", "2026-04-14"]);
    expect(yearQuestion(answered)).toBeNull();
  });

  it("ENG-04@engine FR 4: columns that look the same read nothing while an open order may still tell them apart", () => {
    const decision = decide([
      ["03/04/2026", "13/04/2026"],
      ["03/04/2026", "2026-04-13"],
    ]);
    expect(decision.primary).toMatchObject({ value: "0", because: "same-in-all-rows" });
    expect(dateQuestion(decision)?.columns).toEqual([1]);
    expect(mainDates(decision)).toBeNull();
    const differing = answerDateOrder(decision, "mdy");
    expect(differing.primary!.basis).toBe("open");
    expect(mainDates(differing)).toBeNull();
    expect(mainDates(answerPrimaryDate(differing, 1))?.dates).toEqual(["2026-03-04", "2026-04-13"]);
    expect(mainDates(answerDateOrder(decision, "dmy"))?.dates).toEqual(["2026-04-03", "2026-04-13"]);
  });

  it("ENG-04@engine, edge case 8: a proven order still leaves the main date to the person", () => {
    const decision = decide([
      ["03/04/2026", "05/04/2026"],
      ["2026-04-04", "2026-04-06"],
    ]);
    expect(mainDates(decision)).toBeNull();
    expect(mainDates(answerPrimaryDate(decision, 0))?.dates).toEqual(["2026-04-03", "2026-04-05"]);
    expect(mainDates(answerPrimaryDate(decision, 1))?.dates).toEqual(["2026-04-04", "2026-04-06"]);
  });

  it("ENG-04@engine FR 4: the operations of the ledger carry the dates of the chosen column", () => {
    const columns = [march(0), march(2)];
    const records = [
      ["Booked", "Done", "Description", "Amount"],
      ...march(0).map((_, row) => [columns[0]![row]!, columns[1]![row]!, "Shop", "-10"]),
    ];
    for (const column of [0, 1]) {
      const decision = answerPrimaryDate(decide(columns), column);
      const main = mainDates(decision)!;
      const layout: TableLayout = {
        headerRecords: new Set([0]),
        firstRecord: 1,
        lastRecord: records.length - 1,
        columns: 4,
        dateColumn: main.column,
        amountColumns: [3],
        balanceColumn: null,
        stateColumn: null,
        descriptionColumns: [2],
        balanceRecords: new Set(),
        totalRecords: new Set(),
        readDate: dateReader(decision.columns[main.column]!),
        readFigure: (text) =>
          text === "-10" ? { kind: "value", value: new Decimal(text) } : { kind: "unreadable" },
        readState: () => ({ pending: false, open: false }),
      };
      const dates = buildLedger(records, layout)
        .records.slice(1)
        .map((record) => record.date);
      expect(dates).toEqual(columns[column]);
    }
  });
});
