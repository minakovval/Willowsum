// ENG-04@engine: every functional requirement, acceptance criterion and edge case of the domain part.
import { describe, expect, it } from "vitest";

import { rowOrder } from "../direction/chain.ts";
import { lines, openFields, search } from "../search/fixtures.test-helper.ts";
import {
  answerDateOrder,
  answerPrimaryDate,
  answerYear,
  dateQuestion,
  dateReader,
  dateReadings,
  decideDates,
  operationDates,
  readDateCell,
  yearQuestion,
  type DateDecision,
  type DatesInput,
} from "./column.ts";
import { parseDate } from "./parse.ts";

const UPLOADED = "2026-12-25";
const decide = (cells: readonly string[], extra: Partial<DatesInput> = {}) =>
  decideDates({ columns: [{ cells }], uploadedOn: UPLOADED, ...extra });
const read = (decision: DateDecision, text: string, column = 0) => {
  const { reading } = readDateCell(decision.columns[column]!, text);
  return reading.kind === "value" ? reading.value : reading.kind;
};
const marks = (decision: DateDecision, text: string) => readDateCell(decision.columns[0]!, text).marks;
const all = (decision: DateDecision, cells: readonly string[], column = 0) =>
  cells.map((cell) => read(decision, cell, column));
const rule = (decision: DateDecision, column = 0) => decision.columns[column]!.rule;

describe("one order per column, with its proof", () => {
  it("ENG-04@engine FR 1: a value with one possible order decides the whole column", () => {
    const cells = ["03/04/2026", "25/04/2026"];
    const decision = decide(cells);
    expect(rule(decision)).toMatchObject({ value: "dmy", basis: "proof", because: "one-reading" });
    expect(all(decision, cells)).toEqual(["2026-04-03", "2026-04-25"]);
    expect(read(decision, "04/25/2026")).toBe("unreadable");
    expect(dateQuestion(decision)).toBeNull();
  });

  it("ENG-04@engine FR 1: a month name and a leading four-digit or era year prove by themselves", () => {
    expect(rule(decide(["3 Mar 2026", "Mar 5, 2026"]))).toMatchObject({
      basis: "proof",
      because: "month-name",
    });
    expect(
      all(decide(["x"]), ["3 березня 2026", "3. März 2026", "3 de marzo de 2026", "March 3 2026"]),
    ).toEqual(Array(4).fill("2026-03-03"));
    const iso = decide(["2026-03-04", "2026.3.5", "20260306", "2026. 03. 07."]);
    expect(rule(iso)).toMatchObject({ value: "ymd", basis: "proof", because: "year-first" });
    expect(all(iso, ["2026-03-04", "2026.3.5", "20260306", "2026. 03. 07."])).toEqual(
      ["04", "05", "06", "07"].map((day) => `2026-03-${day}`),
    );
    expect(read(iso, "2026-13-05")).toBe("unreadable");
    expect(read(decide(["R8.3.15"]), "令和8年3月15日")).toBe("2026-03-15");
  });

  it("ENG-04@engine FR 1: a number above 12 proves nothing when the year has two digits", () => {
    const decision = decide(["25/03/26", "03/04/26"]);
    expect(rule(decision)).toMatchObject({ value: null, basis: "open", because: "no-proof" });
    expect(rule(decide(["05/13/14", "03/04/14"]))).toMatchObject({ value: "mdy", because: "one-reading" });
  });

  it("ENG-04@engine FR 1: two values that only together leave one order are no proof", () => {
    // «13/05/14» reads as day first or year first, «03/12/15» too read month first: nothing alone decides.
    const decision = decide(["13/05/14", "10/11/12"]);
    expect(rule(decision).basis).toBe("open");
  });

  it("ENG-04@engine FR 1: a two-digit value whose only reading is implausible proves nothing", () => {
    const decision = decide(["29/02/25", "03/04/25"]);
    expect(rule(decision).basis).toBe("open");
    expect(read(decision, "29/02/25")).toBe("unreadable");
  });

  it("ENG-04@engine FR 1: the statement period needs two dates only in one reading and none only in another", () => {
    const period = ["2026-04-01", "2026-04-30"] as const;
    expect(rule(decide(["03.04.2026", "05.04.2026"], { period }))).toMatchObject({
      value: "dmy",
      because: "statement-period",
    });
    expect(rule(decide(["03.04.2026", "05.05.2026"], { period })).basis).toBe("open");
    // Two dates fall in it only day first, one only month first.
    expect(rule(decide(["03.04.2026", "05.04.2026", "04.07.2026"], { period })).basis).toBe("open");
    // A reversed period or a yearless one is none.
    expect(rule(decide(["03.04.2026", "05.04.2026"], { period: ["2026-04-30", "2026-04-01"] })).basis).toBe(
      "open",
    );
    expect(rule(decide(["03.04.2026", "05.04.2026"], { period: ["1 April", "30 April"] })).basis).toBe(
      "open",
    );
  });

  it("ENG-04@engine FR 1: a second column proves with two records within five days and none for another reading", () => {
    const two = (first: string[], second: string[]) =>
      decideDates({ columns: [{ cells: first }, { cells: second }], uploadedOn: UPLOADED });
    expect(rule(two(["03/04/2026", "05/04/2026"], ["2026-04-08", "2026-04-10"])).because).toBe(
      "second-date-column",
    );
    expect(rule(two(["03/04/2026", "05/04/2026"], ["2026-04-09", "2026-04-11"])).basis).toBe("open");
    expect(rule(two(["03/04/2026", "05/04/2026"], ["2026-04-04", ""])).basis).toBe("open");
    expect(
      rule(two(["03/04/2026", "05/04/2026", "06/07/2026"], ["2026-04-04", "2026-04-06", "2026-06-08"])).basis,
    ).toBe("open");
    // A second column that is itself open proves nothing.
    expect(rule(two(["03/04/2026", "05/04/2026"], ["04/04/2026", "06/04/2026"])).basis).toBe("open");
  });

  it("ENG-04@engine FR 2: without a proof the field stays open with every reading that differs", () => {
    const decision = decide(["10.11.12"]);
    expect(rule(decision).alive).toEqual(["dmy", "mdy", "ymd", "ydm"]);
    expect(rule(decide(["03.04.2026"], { prefer: "mdy" })).alive).toEqual(["mdy", "dmy"]);
    expect(rule(decide(["03.04.2026"])).alive).toEqual(["dmy", "mdy"]);
    expect(all(decision, ["10.11.12"])).toEqual(["unreadable"]);
    // Where every reading gives the same date nothing is asked.
    const same = decide(["05.05.2026"]);
    expect(dateQuestion(same)).toBeNull();
    expect(read(same, "05.05.2026")).toBe("2026-05-05");
  });

  it("ENG-04@engine FR 2: the answer goes to the open column and never overrides a proof", () => {
    const answered = answerDateOrder(decide(["03.04.2026"]), "mdy");
    expect(rule(answered)).toMatchObject({ value: "mdy", basis: "person" });
    expect(read(answered, "03.04.2026")).toBe("2026-03-04");
    expect(dateQuestion(answered)).toBeNull();
    expect(rule(answerDateOrder(decide(["25.04.2026"]), "mdy")).value).toBe("dmy");
    expect(rule(answerDateOrder(decide(["03.04.2026"]), "ymd")).basis).toBe("open");
  });

  it("ENG-04@engine FR 3: a date out of range gets a mark", () => {
    const decision = decide(["2026-06-05"], { period: ["2026-06-01", "2026-06-30"] });
    expect(marks(decision, "2026-06-05")).toEqual([]);
    expect(marks(decision, "1969-12-31")).toEqual(["outside-period", "before-1970"]);
    expect(marks(decision, "1970-01-01")).toEqual(["outside-period"]);
    const plain = decide(["2026-06-05"]);
    expect(marks(plain, "2026-12-26")).toEqual([]);
    expect(marks(plain, "2026-12-27")).toEqual(["after-upload", "not-yet-posted"]);
    expect(marks(plain, "2062-06-05")).toEqual(["after-upload"]);
  });

  it("ENG-04@engine FR 4: every date column is kept with its source text, the names only order the variants", () => {
    const decision = decideDates({
      columns: [
        { cells: ["2026-03-03"], role: "posting" },
        { cells: ["2026-03-01"], role: "operation" },
      ],
      uploadedOn: UPLOADED,
    });
    expect(decision.primary).toMatchObject({ value: null, basis: "open", alive: ["1", "0"] });
    expect(operationDates(decision, 0)).toEqual([
      { column: 0, role: "posting", text: "2026-03-03", date: "2026-03-03" },
      { column: 1, role: "operation", text: "2026-03-01", date: "2026-03-01" },
    ]);
    expect(answerPrimaryDate(decision, 0).primary).toMatchObject({ value: "0", basis: "person" });
    expect(answerPrimaryDate(decision, 5).primary!.basis).toBe("open");
    expect(decide(["2026-03-03"]).primary).toBeNull();
  });

  it("ENG-04@engine FR 5: two-digit and missing years come from the period", () => {
    const period = ["2025-12-15", "2026-01-14"] as const;
    const short = decide(["25.12.25", "05.01.26", "06.01.26"], { period });
    expect(all(short, ["25.12.25", "05.01.26"])).toEqual(["2025-12-25", "2026-01-05"]);
    expect(read(decide(["25.12.99"], { period: ["1999-12-01", "1999-12-31"] }), "25.12.99")).toBe(
      "1999-12-25",
    );
    const long = decide(["25.01"], { period: ["2025-01-01", "2026-01-31"] });
    expect(read(long, "25.01")).toBe("unreadable");
    expect(yearQuestion(long)!.examples[0]).toMatchObject({ text: "25.01", years: [2025, 2026] });
    // Outside the period nothing is guessed.
    const outside = decide(["25.06"], { period });
    expect(yearQuestion(outside)!.examples[0]!.years).toEqual([2025, 2026]);
    const answered = answerYear(long, 2025);
    expect(read(answered, "25.01")).toBe("2025-01-25");
    expect(yearQuestion(answered)).toBeNull();
    // The answer never replaces a year the period gives.
    expect(read(answerYear(decide(["20.12"], { period }), 2030), "20.12")).toBe("2025-12-20");
    expect(marks(long, "25.01")).toEqual(["year-open"]);
  });

  it("ENG-04@engine FR 5: a two-digit year without a period is the one near the upload", () => {
    const decision = decide(["25/12/99", "13/05/2026"]);
    expect(read(decision, "25/12/99")).toBe("1999-12-25");
    expect(read(decision, "25/12/36")).toBe("2036-12-25");
    expect(read(decision, "25/12/37")).toBe("1937-12-25");
  });

  it("ENG-04@engine FR 6: time and zone never move the printed day", () => {
    for (const time of [
      "T23:30:00-05:00",
      " 00:10:00.123Z",
      "T00:10+14:00",
      " 11:59 PM",
      " 23:59:59 +0300",
    ]) {
      const cell = `2026-05-31${time}`;
      expect(read(decide([cell]), cell)).toBe("2026-05-31");
    }
    expect(read(decide(["31.05.2026 23:59"]), "31.05.2026 23:59")).toBe("2026-05-31");
    expect(read(decide(["20260531233000[-5:EST]"]), "20260531233000[-5:EST]")).toBe("2026-05-31");
    expect(read(decide(["2026-05-31"]), "2026-05-31 25:00")).toBe("unreadable");
  });

  it("ENG-04@engine FR 7: contradicting proofs leave the column without one", () => {
    const period = ["2026-04-01", "2026-04-30"] as const;
    const decision = decide(["03.04.2026", "05.04.2026", "04.25.2026"], { period });
    expect(rule(decision)).toMatchObject({ value: null, basis: "open", because: "conflicting-notation" });
    expect(decision.columns[0]!.review).toBe(true);
    expect(read(decision, "03.04.2026")).toBe("unreadable");
    expect(dateQuestion(decision)).toBeNull();
    expect(rule(answerDateOrder(decision, "dmy")).basis).toBe("open");
    expect(dateReadings(decision.columns[0]!)).toEqual([]);
  });

  it("ENG-04@engine FR 8: the date rule has a calendar, Gregorian for new rules", () => {
    expect(decide(["03.04.2026"]).columns[0]!.format).toEqual({ order: null, calendar: "gregorian" });
    const buddhist = decide(["25/04/2569"]);
    expect(buddhist.columns[0]!.format.calendar).toBe("buddhist");
    expect(read(buddhist, "25/04/2569")).toBe("2026-04-25");
    expect(read(buddhist, "25/04/2026")).toBe("unreadable");
    const mixed = decide(["25/04/2569", "26/04/2026"]);
    expect(mixed.columns[0]!.format.calendar).toBe("gregorian");
    expect(read(mixed, "25/04/2569")).toBe("unreadable");
    expect(decide(["R8.3.15"]).columns[0]!.format.calendar).toBe("japanese");
  });
});

describe("acceptance criteria", () => {
  it("ENG-04@engine AC1: two dates without a period give one question with both readings", () => {
    const decision = decide(["03.04.2026", "05.06.2026"]);
    const question = dateQuestion(decision)!;
    expect(question.variants).toEqual(["dmy", "mdy"]);
    expect(question.columns).toEqual([0]);
    expect(question.examples[0]).toMatchObject({ text: "03.04.2026", dates: ["2026-04-03", "2026-03-04"] });
    expect(question.examples).toHaveLength(2);
  });

  it("ENG-04@engine AC2: with the period of April nothing is asked", () => {
    const cells = ["03.04.2026", "05.04.2026"];
    const decision = decide(cells, { period: ["01.04.2026", "30.04.2026"] });
    expect(dateQuestion(decision)).toBeNull();
    expect(read(decision, cells[0]!)).toBe("2026-04-03");
  });

  it("ENG-04@engine AC3: 2062 in a statement of June 2026 is marked as outside the period", () => {
    const decision = decide(["2062-06-05"], { period: ["2026-06-01", "2026-06-30"] });
    expect(marks(decision, "2062-06-05")).toContain("outside-period");
  });

  it("ENG-04@engine AC4: a payment ten days after the upload is not yet posted", () => {
    expect(marks(decide(["2027-01-04"]), "2027-01-04")).toContain("not-yet-posted");
  });

  it("ENG-04@engine AC5: three differing dates are all kept and the card asks for the main one", () => {
    const decision = decideDates({
      columns: [
        { cells: ["2026-03-01"], role: "operation" },
        { cells: ["2026-03-03"], role: "posting" },
        { cells: ["2026-03-04"], role: "value" },
      ],
      uploadedOn: UPLOADED,
    });
    expect(operationDates(decision, 0).map((d) => [d.text, d.date])).toEqual(
      ["2026-03-01", "2026-03-03", "2026-03-04"].map((d) => [d, d]),
    );
    expect(decision.primary).toMatchObject({ basis: "open", alive: ["0", "1", "2"] });
  });

  it("ENG-04@engine AC6: columns equal in every row ask nothing", () => {
    const cells = ["03.04.2026", "05.06.2026", ""];
    const decision = decideDates({ columns: [{ cells }, { cells }], uploadedOn: UPLOADED });
    expect(decision.primary).toMatchObject({ value: "0", basis: "proof", because: "same-in-all-rows" });
    const written = decideDates({
      columns: [{ cells: ["2026-04-03"] }, { cells: ["3 Apr 2026"] }],
      uploadedOn: UPLOADED,
    });
    expect(written.primary!.basis).toBe("proof");
  });

  it("ENG-04@engine AC7: a new rule is Gregorian and a Buddhist rule keeps its calendar", () => {
    expect(decide(["25.04.2026"]).columns[0]!.format.calendar).toBe("gregorian");
    const stored = decide(["25.04.2569"], { calendar: "buddhist" });
    expect(stored.columns[0]!.format.calendar).toBe("buddhist");
    expect(read(stored, "25.04.2569")).toBe("2026-04-25");
  });
});

describe("edge cases", () => {
  it("ENG-04@engine, edge case 1: dates without a year across New Year", () => {
    const cells = ["20.12", "05.01"];
    const decision = decide(cells, { period: ["15.12.2025", "14.01.2026"] });
    expect(all(decision, cells)).toEqual(["2025-12-20", "2026-01-05"]);
    expect(yearQuestion(decision)).toBeNull();
  });

  it("ENG-04@engine, edge case 2: a time zone does not move the day", () => {
    const cell = "2026-05-31T23:30:00-05:00";
    expect(read(decide([cell]), cell)).toBe("2026-05-31");
  });

  it("ENG-04@engine, edge case 3: rising dates prove nothing", () => {
    const decision = decide(["01/02/2026", "01/05/2026", "01/09/2026", "01/12/2026"]);
    expect(rule(decision).basis).toBe("open");
    expect(dateQuestion(decision)!.columns).toEqual([0]);
    expect(rowOrder([dateReadings(decision.columns[0]!)])).toBe("oldest-first");
  });

  it("ENG-04@engine, edge case 4: an ambiguous period proves nothing", () => {
    const decision = decide(["03/02/2026", "05/02/2026"], { period: ["01/02/2026", "12/02/2026"] });
    expect(dateQuestion(decision)).not.toBeNull();
    expect(marks(decision, "05/05/2026")).toEqual([]);
  });

  it("ENG-04@engine, edge case 5: two-digit years show every reading, year first included", () => {
    const question = dateQuestion(decide(["10.11.12", "11.12.12"]))!;
    expect(question.variants).toContain("ymd");
    expect(new Set(question.examples[0]!.dates).size).toBe(4);
  });

  it("ENG-04@engine, edge case 6: contradicting values are marked, the rest is unrecognised", () => {
    const decision = decide(["13/01/2026", "01/14/2026", "02/03/2026"]);
    expect(all(decision, ["13/01/2026", "01/14/2026", "02/03/2026"])).toEqual([
      "2026-01-13",
      "2026-01-14",
      "unreadable",
    ]);
    expect(marks(decision, "13/01/2026")).toContain("conflicting-orders");
    expect(decision.columns[0]!.review).toBe(true);
  });

  it("ENG-04@engine, edge case 7: day first or year first", () => {
    const question = dateQuestion(decide(["26/03/15", "26/03/20", "26/03/25"]))!;
    expect(question.variants).toEqual(["dmy", "ymd"]);
    expect(question.examples[0]!.dates).toEqual(["2015-03-26", "2026-03-15"]);
  });

  it("ENG-04@engine, edge case 8: a second column proves the order and only the main date is asked", () => {
    const decision = decideDates({
      columns: [{ cells: ["03/04/2026", "05/04/2026"] }, { cells: ["2026-04-04", "2026-04-06"] }],
      uploadedOn: UPLOADED,
    });
    expect(read(decision, "03/04/2026")).toBe("2026-04-03");
    expect(dateQuestion(decision)).toBeNull();
    expect(decision.primary!.basis).toBe("open");
  });
});

describe("guards", () => {
  it("ENG-04@engine FR 1: impossible dates are unreadable, never shifted", () => {
    const decision = decide(["25.04.2026"]);
    for (const cell of ["31.02.2026", "29.02.2025", "31.04.2026", "00.04.2026", "25.00.2026", "32.01.2026"]) {
      expect(read(decision, cell)).toBe("unreadable");
    }
    expect(read(decision, "29.02.2028")).toBe("2028-02-29");
    expect(read(decision, "29.02.2000")).toBe("2000-02-29");
    expect(read(decision, "29.02.2100")).toBe("unreadable");
    const yearless = decide(["29.02"], { period: ["2025-01-01", "2025-12-31"] });
    expect(marks(yearless, "29.02")).toEqual([]);
    expect(yearQuestion(yearless)).toBeNull();
    expect(read(answerYear(decide(["29.02"]), 2025), "29.02")).toBe("unreadable");
  });

  it("ENG-04@engine FR 1: invisible, look-alike and foreign characters make a cell unreadable", () => {
    const decision = decide(["25.04.2026"]);
    expect(read(decision, "\u200e25.04.2026\u200f")).toBe("2026-04-25");
    for (const cell of [
      "2\u200b5.04.2026",
      "25.\u200b04.2026",
      "3 M\u200bar 2026",
      "3 Маr 2026", // Cyrillic letters in «Mar»
      "２５.04.2026",
      "25.04-2026",
      "25.04.2026 x",
      "3 Marx 2026",
      "Mar 2026",
      "3 čer 2026",
      `25.04.2026${" ".repeat(60)}`,
    ]) {
      expect(read(decision, cell), JSON.stringify(cell)).toBe("unreadable");
    }
    for (const cell of ["", "  ", "-", "n/a"]) expect(read(decision, cell)).toBe("empty");
  });

  it("ENG-04@engine FR 1: month names of every supported language are whole words", () => {
    const names = [
      "March",
      "März",
      "mars",
      "marzo",
      "março",
      "maart",
      "marca",
      "března",
      "marec",
      "martie",
      "március",
      "Μαρτίου",
      "ΜΑΡΤΙΟΥ",
      "mars",
      "marts",
      "maaliskuuta",
      "березня",
      "бер.",
      "mrt",
      "Mär",
    ];
    const decision = decide(["x"]);
    for (const name of names) expect(read(decision, `3 ${name} 2026`), name).toBe("2026-03-03");
    expect(read(decision, "03-MAR-26")).toBe("2026-03-03");
    expect(read(decision, "2026 March 3")).toBe("2026-03-03");
    expect(read(decide(["25.04.2026 р."]), "25.04.2026 р.")).toBe("2026-04-25");
  });

  it("ENG-04@engine FR 2: the ledger reader and the chain get the same decision", () => {
    const decision = decide(["25.04.2026", "26.04.2026", "nonsense"]);
    const column = decision.columns[0]!;
    expect(dateReader(column)("25.04.2026")).toEqual({ kind: "value", value: "2026-04-25" });
    expect(dateReadings(column)).toEqual([["2026-04-25", "2026-04-26", null]]);
    const yearless = decide(["25.04"]).columns[0]!;
    expect(dateReadings(yearless)).toEqual([]);
    expect(Object.isFrozen(column)).toBe(true);
    expect(Object.isFrozen(decision.columns)).toBe(true);
    expect(Object.isFrozen(column.format)).toBe(true);
  });

  it("ENG-04@engine FR 3: a wrong upload date is refused without the value", () => {
    expect(() => decide([], { uploadedOn: "25.12.2026" })).toThrow(/upload date/);
  });

  it("ENG-04@engine FR 1: 100 000 rows are decided and read in time", () => {
    const cells = Array.from(
      { length: 100_000 },
      (_, i) => `${String((i % 12) + 1).padStart(2, "0")}/04/2026`,
    );
    const started = performance.now();
    const decision = decideDates({
      columns: [{ cells }, { cells }],
      uploadedOn: UPLOADED,
      period: ["2026-04-01", "2026-04-30"],
    });
    for (const cell of cells) read(decision, cell);
    dateQuestion(decision);
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});

describe("boundaries", () => {
  const april = ["2026-04-01", "2026-04-30"] as const;
  const two = (first: string[], second: string[], extra: Partial<DatesInput> = {}) =>
    decideDates({ columns: [{ cells: first }, { cells: second }], uploadedOn: UPLOADED, ...extra });

  it("ENG-04@engine FR 1: a period includes both ends, is not reversed and is not longer than ten years", () => {
    const decision = decide(["2026-04-01"], { period: april });
    expect(marks(decision, "2026-04-01")).toEqual([]);
    expect(marks(decision, "2026-04-30")).toEqual([]);
    const reversed = decide(["2026-04-15"], { period: ["2026-04-30", "2026-04-01"] });
    expect(marks(reversed, "2026-04-15")).toEqual([]);
    const endless = decide(["2026-04-15"], { period: ["2000-01-01", "2011-01-01"] });
    expect(marks(endless, "1999-01-01")).toEqual([]);
  });

  it("ENG-04@engine FR 1: a date that fits the period both ways casts no vote", () => {
    const period = ["2026-03-01", "2026-04-13"] as const;
    expect(rule(decide(["03.04.2026", "05.04.2026"], { period })).basis).toBe("open");
    // Both dates fit day first and year first alike, so two orders remain and neither is proven.
    expect(rule(decide(["12.04.12", "12.05.12"], { period: ["2012-04-01", "2012-05-31"] })).basis).toBe(
      "open",
    );
  });

  it("ENG-04@engine FR 1: the value itself is named as the proof before the period", () => {
    const decision = decide(["25.04.2026", "03.04.2026", "05.04.2026"], { period: april });
    expect(rule(decision).because).toBe("one-reading");
  });

  it("ENG-04@engine FR 1: a column the period or a contradiction decides is no witness", () => {
    const period = ["2026-04-01", "2026-04-05"] as const;
    const near = two(["03.04.2026", "05.04.2026"], ["06/04/2026", "07/04/2026"], { period });
    expect(rule(near).because).toBe("statement-period");
    expect(rule(near, 1).basis).toBe("open");
    const torn = two(["13/01/2026", "01/14/2026"], ["12/01/2026", "11/01/2026"]);
    expect(rule(torn, 1).basis).toBe("open");
  });

  it("ENG-04@engine FR 2: orders that give the same dates or do not read every row are no variants", () => {
    expect(rule(decide(["12.04.12"])).alive).toEqual(["dmy", "mdy"]);
    expect(rule(decide(["03.04.2026", "10.11.12"])).alive).toEqual(["dmy", "mdy"]);
  });

  it("ENG-04@engine FR 2: the examples are two different doubtful rows", () => {
    const one = dateQuestion(decide(["2026-01-01", "03.04.2026"]))!;
    expect(one.examples.map((e) => e.text)).toEqual(["03.04.2026"]);
    const repeated = dateQuestion(decide(["03.04.2026", "03.04.2026", "05.06.2026"]))!;
    expect(repeated.examples.map((e) => e.text)).toEqual(["03.04.2026", "05.06.2026"]);
  });

  it("ENG-04@engine FR 4: rows that differ only in unreadable text still differ", () => {
    expect(two(["2026-03-03", "foo"], ["2026-03-03", "bar"]).primary!.basis).toBe("open");
    expect(two(["2026-03-03", "foo"], ["2026-03-03", "foo"]).primary!.basis).toBe("proof");
  });

  it("ENG-04@engine FR 5: the century of a short year is the one nearest to the period", () => {
    const before = decide(["13.01.2001"], { period: ["2001-01-01", "2001-01-31"] });
    expect(read(before, "25.12.99")).toBe("1999-12-25");
    const after = decide(["13.12.1999"], { period: ["1999-12-01", "1999-12-31"] });
    expect(read(after, "25.01.00")).toBe("2000-01-25");
  });

  it("ENG-04@engine FR 5: 29 February takes the leap year of the period", () => {
    const decision = decide(["29.02"], { period: ["2027-01-01", "2028-12-31"] });
    expect(yearQuestion(decision)).toBeNull();
    expect(read(decision, "29.02")).toBe("2028-02-29");
  });

  it("ENG-04@engine FR 5: the year question shows two rows and takes only a four-digit year", () => {
    const decision = decide(["25.04", "26.04", "27.04"]);
    expect(yearQuestion(decision)!.examples).toHaveLength(2);
    for (const year of [1969, 10_000, 2025.5]) expect(answerYear(decision, year)).toBe(decision);
    expect(read(answerYear(decision, 1970), "25.04")).toBe("1970-04-25");
  });

  it("ENG-04@engine FR 8: one Japanese date does not change the calendar of a column", () => {
    expect(decide(["R8.3.15", "2026-03-16"]).columns[0]!.format.calendar).toBe("gregorian");
    const stored = decide(["25/04/2569"], { calendar: "buddhist" });
    expect(read(stored, "25/04/69")).toBe("unreadable");
  });

  it("ENG-04@engine FR 3: an upload date that is in no calendar is refused", () => {
    for (const uploadedOn of ["2026-02-30", "2026-13-01", "2026-00-10", "x2026-01-01"]) {
      expect(() => decide([], { uploadedOn })).toThrow(/upload date/);
    }
  });

  it("ENG-04@engine FR 4: the source texts are a frozen copy", () => {
    const cells = ["2026-03-03"];
    const column = decide(cells).columns[0]!;
    cells[0] = "changed";
    expect(column.cells).toEqual(["2026-03-03"]);
    expect(Object.isFrozen(column.cells)).toBe(true);
  });

  it("ENG-04@engine FR 1: the writing of a date has limits", () => {
    for (const cell of ["25.04.0026", "18990101", "27010101", "1.2.3", "01.02.003", "3 Marx 2026"]) {
      expect(parseDate(cell)?.candidates ?? [], cell).toEqual([]);
    }
    expect(parseDate("3 Marx 2026")).toBeNull();
    expect(parseDate("19000101")!.candidates).toHaveLength(1);
    expect(parseDate("13.04.5")!.candidates.map((c) => c.order)).toEqual(["ymd", "ydm"]);
    expect(parseDate("3.04.05")!.candidates.map((c) => c.order)).toEqual(["dmy", "mdy"]);
    expect(parseDate("20260531233000[-5:E\u200bST]")).toBeNull();
  });

  it("ENG-04@engine FR 2: the row the variants tell apart the most comes first of two", () => {
    const question = dateQuestion(decide(["12.04.12", "12.05.12", "10.11.12"]))!;
    expect(question.examples.map((e) => e.text)).toEqual(["10.11.12", "12.04.12"]);
  });

  it("ENG-04@engine FR 1: a two-digit date before 1970 proves nothing", () => {
    expect(rule(decide(["25.12.50", "03.04.26"])).basis).toBe("open");
  });

  it("ENG-04@engine FR 1: a month name written with a separate accent is the same name", () => {
    expect(read(decide(["x"]), "3 Ma\u0308rz 2026")).toBe("2026-03-03");
  });

  it("ENG-04@engine FR 3: the day after the end of February is one day ahead", () => {
    const decision = decide(["2026-03-01"], { uploadedOn: "2026-02-28" });
    expect(marks(decision, "2026-03-01")).toEqual([]);
    const later = decide(["2026-02-28"], { uploadedOn: "2026-03-01" });
    expect(marks(later, "2026-02-28")).toEqual([]);
  });

  it("ENG-04@engine FR 4: spaces around a text do not make columns differ, a longer column does", () => {
    expect(two(["2026-03-03", " foo"], ["2026-03-03", "foo "]).primary!.basis).toBe("proof");
    expect(two(["2026-03-03"], ["2026-03-03", "2026-03-04"]).primary!.basis).toBe("open");
  });
});

describe("review round 1", () => {
  const april = ["2026-04-01", "2026-04-30"] as const;

  it("ENG-04@engine FR 1: a date that fits in two orders is no vote for the period or the second column", () => {
    // «04/04/26» is 4 April day first and month first alike: one date alone is left to tell the two apart.
    expect(rule(decide(["04/04/26", "05/04/26"], { period: april })).basis).toBe("open");
    const columns = [{ cells: ["04/04/26", "05/04/26"] }, { cells: ["2026-04-05", "2026-04-06"] }];
    expect(rule(decideDates({ columns, uploadedOn: UPLOADED })).basis).toBe("open");
    expect(rule(decide(["04/04/26", "05/04/26", "06/04/26"], { period: april })).value).toBe("dmy");
    // A day-first file with two dates of February before its period must not turn into a month-first one.
    const march = ["2026-03-01", "2026-03-31"] as const;
    expect(rule(decide(["23.02.26", "03.02.26", "03.03.26"], { period: march })).basis).toBe("open");
  });

  it("ENG-04@engine FR 1: one date repeated is one date for the period", () => {
    expect(rule(decide(["05/04/2026", "05/04/2026"], { period: april })).basis).toBe("open");
  });

  it("ENG-04@engine FR 1: a date with one reading speaks against another order", () => {
    const decision = decide(["11/01/27", "10/01/27", "01/13/27"], { period: ["2026-12-01", "2027-01-31"] });
    expect(rule(decision).basis).toBe("open");
  });

  it("ENG-04@engine FR 2: a mistyped date does not take the true order out of the question", () => {
    for (const typo of ["31/04/26", "29/02/26", "30/02/12"]) {
      const decision = decide(["03/04/26", "05/06/26", typo]);
      expect(rule(decision).alive, typo).toContain("dmy");
      expect(read(answerDateOrder(decision, "dmy"), "03/04/26")).toBe("2026-04-03");
    }
  });

  it("ENG-04@engine FR 1: two identical rows are one date for the period", () => {
    expect(rule(decide(["03.04.2026", "03.04.2026"], { period: april })).basis).toBe("open");
  });

  it("ENG-04@engine FR 1: a month that is another one in Croatian is never read silently", () => {
    for (const cell of ["15. listopada 2026", "15 lip 2026", "15 srp 2026", "15 lis 2026"]) {
      expect(marks(decide([cell]), cell), cell).toContain("month-doubtful");
    }
    expect(marks(decide(["15 lipca 2026"]), "15 lipca 2026")).toEqual([]);
    expect(dateReadings(decide(["15 lip 2026"]).columns[0]!)).toEqual([]);
    // Such a month makes no period and no witness.
    const period = ["1 lip 2026", "31 lip 2026"] as const;
    expect(rule(decide(["03.07.2026", "05.07.2026"], { period })).basis).toBe("open");
    const columns = [{ cells: ["03/07/2026", "05/07/2026"] }, { cells: ["3 lip 2026", "5 lip 2026"] }];
    expect(rule(decideDates({ columns, uploadedOn: UPLOADED })).basis).toBe("open");
  });

  it("ENG-04@engine FR 5: a month and a year of the period are asked, not taken as a day", () => {
    const march = ["2026-03-01", "2026-03-31"] as const;
    for (const cell of ["Mar-26", "Mar 26", "03/26"]) {
      const decision = decide([cell, cell], { period: march });
      expect(read(decision, cell), cell).toBe("unreadable");
      expect(dateQuestion(decision) ?? yearQuestion(decision), cell).not.toBeNull();
      expect(rule(decision).because, cell).not.toBe("statement-period");
      expect(rule(decision).because, cell).not.toBe("one-reading");
    }
    // Another day beside it shows that the numbers are days.
    const days = decide(["Mar 25", "Mar 26"], { period: march });
    expect(read(days, "Mar 26")).toBe("2026-03-26");
    expect(read(decide(["26.03", "25.03"], { period: march }), "26.03")).toBe("2026-03-26");
  });

  it("ENG-04@engine FR 2: the question shows a row of every open column", () => {
    const columns = [{ cells: ["03/04/2026", "05/06/2026"] }, { cells: ["07/08/2026", "09/10/2026"] }];
    const question = dateQuestion(decideDates({ columns, uploadedOn: UPLOADED }))!;
    expect(question.examples.map((e) => e.column)).toEqual([0, 1]);
  });

  it("ENG-04@engine FR 8: a Buddhist calendar taken from the digits is marked, a stored one is not", () => {
    expect(marks(decide(["2526-06-05"]), "2526-06-05")).toContain("calendar-inferred");
    const stored = decide(["2569-06-05"], { calendar: "buddhist" });
    expect(marks(stored, "2569-06-05")).toEqual([]);
  });

  it("ENG-04@engine FR 1: a two-digit year in front of a month name is not silent", () => {
    expect(marks(decide(["26-Mar-03"]), "26-Mar-03")).toContain("year-place-doubtful");
    expect(marks(decide(["03-Mar-26"]), "03-Mar-26")).toEqual([]);
  });
});

describe("a second column proves by two different dates", () => {
  const two = (first: string[], second: string[]) =>
    decideDates({ columns: [{ cells: first }, { cells: second }], uploadedOn: UPLOADED });

  it("ENG-04@engine, edge case 9: two rows of one date are asked about, no order chosen", () => {
    const decision = two(["06/05/2026", "06/05/2026"], ["2026-05-07", "2026-05-07"]);
    expect(rule(decision)).toMatchObject({ value: null, basis: "open", because: "no-proof" });
    expect(dateQuestion(decision)!.variants).toHaveLength(2);
  });

  it("ENG-04@engine FR 1: two different dates of the column still prove the order", () => {
    const decision = two(["06/05/2026", "07/05/2026"], ["2026-05-07", "2026-05-08"]);
    expect(rule(decision)).toMatchObject({ value: "dmy", basis: "proof", because: "second-date-column" });
  });
});

// A column of times only is no date column (FR 1).
const timed = (dates: readonly [string, string], times: readonly [string, string]) =>
  lines(
    "Date; Time; Text; Amount; Balance",
    `${dates[0]}; ${times[0]}; Shop A; -12,00; 988,00`,
    `${dates[1]}; ${times[1]}; Shop B; -20,00; 968,00`,
    `${dates[1]}; ${times[1]}; Shop C; -8,00; 960,00`,
  );

describe("a column of times", () => {
  it.each([
    ["14:05", "09:10"],
    ["14:05:33", "09:10:00"],
    ["2:05 PM", "9:10 AM"],
  ] as const)("ENG-04@engine FR 1: «%s» is no date column", (...times) => {
    const cells = timed(["13.01.2026", "14.01.2026"], times);
    const result = search(cells);
    expect(openFields(result)).not.toContain("primary-date");
    expect(result.dates!.columns).toHaveLength(1);
    expect(() => search(cells, { answers: { table: 1, dateOrder: "mdy" } })).toThrow();
  });

  it("ENG-04@engine FR 1: a column with date and time stays a date column", () => {
    const cells = timed(["13.01.2026 14:05", "14.01.2026 09:10:00"], ["14:05", "09:10"]);
    const answers = { table: 1, roles: { amount: 3, balance: 4 } };
    const result = search(cells, { answers });
    expect(result.reading!.operations.map((o) => o.date)).toEqual(["2026-01-13", "2026-01-14", "2026-01-14"]);
  });

  it("ENG-04@engine FR 1: a table with times and no dates has no dates", () => {
    const result = search(timed(["Kiosk", "Cafe"], ["14:05", "09:10"]));
    expect(result.dates).toBeNull();
  });
});

describe("ENG-04@engine invisible characters around a date", () => {
  it("ENG-04@engine FR 1: a tag character at an edge is dropped, inside it is no date", () => {
    const tag = "\u{e0041}";
    expect(parseDate(`${tag}01.03.2026${tag}`)).toEqual(parseDate("01.03.2026"));
    expect(parseDate(`01.03${tag}.2026`)).toBeNull();
  });
});
