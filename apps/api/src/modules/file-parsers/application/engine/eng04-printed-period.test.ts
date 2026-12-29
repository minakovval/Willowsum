// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { printedPeriod } from "../../domain/engine/index.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineAnswers, EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const read = (lines: readonly string[], more: Partial<EngineInput> = {}, answers: EngineAnswers = {}) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), { ...input, ...more }, answers, zlibUnzip);

const HEADER = "Date;Description;Amount;Balance";
const OPENING = "Opening balance;;;1000.00";
const rows = (...dates: string[]) => {
  const amounts = [-10, -5, 100, -20, -7, 15, -3, -8];
  let balance = 1000;
  return dates.map(
    (date, i) => `${date};Shop ${i};${amounts[i]!.toFixed(2)};${(balance += amounts[i]!).toFixed(2)}`,
  );
};
const days = (from: number, month: string) =>
  Array.from({ length: 8 }, (_, i) => `${String(from + i).padStart(2, "0")}.${month}`);
const APRIL = rows(...days(3, "04.2026"));
const APRIL_READ = Array.from({ length: 8 }, (_, i) => `2026-04-${String(3 + i).padStart(2, "0")}`);
const datesOf = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.date));
const marksOf = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.marks));
/** The opening balance as a row of the table: above the header it stays a line outside every reading. */
const START = ";Opening balance;;1000.00";
const JUNE = "Period: 01.06.2026 - 30.06.2026";
const JUNE_DAYS = Array.from({ length: 8 }, (_, i) => `2026-06-${String(3 + i).padStart(2, "0")}`);
/** The reason the rows of this reading are looked at; null where they are not. */
const reviewed = (reading: ReturnType<typeof read>) => engineChecksOf(reading, false).review?.reason ?? null;
const asked = (reading: ReturnType<typeof read>) => reading.open.map((field) => field.field);
describe("ENG-04@engine: the period printed beside a table is read", () => {
  it.each([
    ["above the table", ["Statement period: 01.04.2026 – 30.04.2026", OPENING, HEADER, ...APRIL]],
    ["below the table", [OPENING, HEADER, ...APRIL, "", "Period;01.04.2026 - 30.04.2026"]],
    ["in two rows", ["Start date;01.04.2026", "End date;30.04.2026", OPENING, HEADER, ...APRIL]],
  ])("ENG-04@engine AC 2: the period %s proves the order, nothing is asked", (_, lines) => {
    const reading = read(lines);
    expect(asked(reading)).not.toContain("date-order");
    expect(datesOf(reading)).toEqual(APRIL_READ);
  });

  it("ENG-04@engine edge case 1 (FR 5): dates without a year take it from a period over the new year", () => {
    const reading = read(
      [
        "Period: 15.12.2025–14.01.2026",
        OPENING,
        HEADER,
        ...rows("20/12", "22/12", "28/12", "31/12", "03/01", "05/01", "09/01", "13/01"),
      ],
      { uploadedOn: "2026-01-20" },
    );
    expect(datesOf(reading)).toEqual([
      "2025-12-20",
      "2025-12-22",
      "2025-12-28",
      "2025-12-31",
      "2026-01-03",
      "2026-01-05",
      "2026-01-09",
      "2026-01-13",
    ]);
    expect(asked(reading)).not.toContain("date-order");
  });

  // A period that was not read asks the order too, so the same file with a period that proves it stands beside.
  it("ENG-04@engine edge case 4 (FR 1, FR 2): a period that reads two ways proves nothing, the order is asked", () => {
    const table = [OPENING, HEADER, ...rows(...Array.from({ length: 8 }, (_, i) => `0${i + 1}/02/2026`))];
    const twoWays = "Period: 01/02/2026 – 12/02/2026";
    expect(printedPeriod([[twoWays]], [0])).toEqual(["01/02/2026", "12/02/2026"]);
    expect(asked(read([twoWays, ...table]))).toContain("date-order");
    expect(asked(read(["Period: 01/02/2026 – 13/02/2026", ...table]))).not.toContain("date-order");
  });

  it("ENG-04@engine AC 3: a date outside the printed period is marked", () => {
    const reading = read([JUNE, HEADER, START, ...rows(...JUNE_DAYS.slice(0, 7), "2062-06-05")]);
    expect(marksOf(reading)).toEqual([...Array(7).fill([]), ["outside-period", "after-upload"]]);
  });

  it("ENG-04@engine FR 1: each table is read under its own period", () => {
    // The second table has its columns in another order, so it is a table of its own.
    const may = APRIL.map((row) => {
      const [date, text, amount, balance] = row.replace(".04.", ".05.").split(";");
      return `${text};${date};${amount};${balance}`;
    });
    const reading = read([
      "Period: 01.04.2026 - 30.04.2026",
      OPENING,
      HEADER,
      ...APRIL,
      "",
      "Period: 01.05.2026 - 31.05.2026",
      "Details;Booked;Sum;Balance",
      ...may,
    ]);
    expect(reading.tables).toHaveLength(2);
    expect(datesOf(reading)).toEqual([...APRIL_READ, ...APRIL_READ.map((d) => d.replace("-04-", "-05-"))]);
    expect(asked(reading)).not.toContain("date-order");
  });

  it("ENG-04@engine FR 1: two different periods prove nothing, the order is asked", () => {
    const reading = read([
      "Period: 01.04.2026 - 30.04.2026",
      "Period: 01.03.2026 - 31.03.2026",
      OPENING,
      HEADER,
      ...APRIL,
    ]);
    expect(asked(reading)).toContain("date-order");
  });

  it("ENG-04@engine FR 1: the caller's period wins over the printed one", () => {
    const reading = read(["Period: 01.03.2026 - 31.03.2026", OPENING, HEADER, ...APRIL], {
      period: ["01.04.2026", "30.04.2026"],
    });
    expect(datesOf(reading)).toEqual(APRIL_READ);
  });

  it("ENG-04@engine FR 1: without a period the order stays asked", () => {
    expect(asked(read([HEADER, ...APRIL]))).toContain("date-order");
  });
});

describe("ENG-04@engine: the marks of the main date stand on the operation", () => {
  const eight = (...last: string[]) => [
    HEADER,
    START,
    ...rows(...JUNE_DAYS.slice(0, 8 - last.length), ...last),
  ];
  const none = (count: number) => Array(count).fill([]);

  it("ENG-04@engine FR 3 and ENG-07@engine FR 9: a normal statement has no date mark and no review", () => {
    const reading = read([JUNE, ...eight()]);
    expect(marksOf(reading)).toEqual(none(8));
    expect(reviewed(reading)).toBeNull();
  });

  it("ENG-07@engine FR 9: a row outside the period makes the review compulsory", () => {
    const reading = read([JUNE, ...eight("2026-07-01")]);
    expect(marksOf(reading)).toEqual([...none(7), ["outside-period"]]);
    expect(reading.status.status).toBe("verified");
    expect(reviewed(reading)).toBe("marks");
    expect(engineChecksOf(reading, false).review!.rows).toEqual([reading.tables[0]!.operations[7]!.row]);
  });

  it("ENG-04@engine AC 4: a payment planned 10 days after the upload is not yet posted", () => {
    const reading = read(eight("2026-07-11"));
    expect(marksOf(reading)).toEqual([...none(7), ["after-upload", "not-yet-posted"]]);
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 3: a date before 1970 is marked", () => {
    const reading = read(eight("1969-12-31"));
    expect(marksOf(reading)).toEqual([...none(7), ["before-1970"]]);
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 3: a period printed far in the future marks the rows, it does not pass them", () => {
    const reading = read(["Period: 01.06.2062 - 30.06.2062", ...eight()]);
    expect(marksOf(reading)).toEqual(Array(8).fill(["outside-period"]));
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 3: a month name that is another month in another language is marked", () => {
    const reading = read(eight(...Array.from({ length: 8 }, (_, i) => `${i + 3} lip 2025`)));
    expect(marksOf(reading)).toEqual(Array(8).fill(["month-doubtful"]));
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 3: a two-digit year that may stand in front is marked", () => {
    const days = "24 24 24 25 25 25 26 26".split(" ");
    const reading = read(eight(...days.map((day) => `${day}-Mar-23`)));
    expect(marksOf(reading)).toEqual(Array(8).fill(["year-place-doubtful"]));
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 3: a calendar taken from the digits of the years is marked", () => {
    const reading = read(eight(...JUNE_DAYS.map((date) => date.replace("2026", "2569"))));
    expect(datesOf(reading)).toEqual(JUNE_DAYS);
    expect(marksOf(reading)).toEqual(Array(8).fill(["calendar-inferred"]));
    expect(reviewed(reading)).toBe("marks");
  });

  it("ENG-04@engine FR 7: rows read under conflicting orders are marked", () => {
    const reading = read([
      HEADER,
      START,
      ...rows(..."13/01 01/14 15/01 16/01 01/17 18/01 19/01 01/20".split(" ").map((day) => `${day}/2026`)),
    ]);
    expect(marksOf(reading)).toEqual(Array(8).fill(["conflicting-orders"]));
    expect(reviewed(reading)).not.toBeNull();
  });

  it("ENG-04@engine FR 3: the marks follow the answered date order", () => {
    const lines = [
      HEADER,
      START,
      ...rows(..."01 02 03 04 05 06 07 08".split(" ").map((d) => `${d}/06/2026`)),
    ];
    const answered = (dateOrder: "dmy" | "mdy") => read(lines, {}, { tables: { "1": { dateOrder } } });
    expect(marksOf(answered("dmy"))).toEqual(none(8));
    // Month first: 6 January to 6 August, the last one after the upload.
    expect(marksOf(answered("mdy"))).toEqual([
      ...none(6),
      ["after-upload", "not-yet-posted"],
      ["after-upload", "not-yet-posted"],
    ]);
  });

  it("ENG-04@engine FR 3: the year the person gave is no mark", () => {
    const lines = [HEADER, START, ...rows(..."03 04 05 06 07 08 09 10".split(" ").map((d) => `${d} Jun`))];
    const reading = read(lines, {}, { tables: { "1": { year: 2026 } } });
    expect(datesOf(reading)).toEqual(JUNE_DAYS);
    expect(marksOf(reading)).toEqual(none(8));
  });

  it("ENG-04@engine FR 3: a row that takes the date above takes its marks", () => {
    const reading = read([JUNE, ...eight("2062-06-05", "", "")]);
    expect(reading.tables[0]!.operations.slice(5).map(({ date }) => date)).toEqual(
      Array(3).fill("2062-06-05"),
    );
    expect(marksOf(reading).slice(5)).toEqual(Array(3).fill(["outside-period", "after-upload"]));
  });

  it("ENG-04@engine FR 3: a pending row without a date has no date mark", () => {
    const status = (i: number) => (i === 7 ? "Pending" : "Completed");
    const lines = rows(...JUNE_DAYS.slice(0, 7), "").map((row, i) => `${row};${status(i)}`);
    const reading = read([JUNE, `${HEADER};Status`, `${START};`, ...lines]);
    const last = reading.tables[0]!.operations.at(-1)!;
    expect(last).toMatchObject({ date: null, pending: true, marks: [] });
  });
});
