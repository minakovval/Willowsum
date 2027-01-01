// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const read = (lines: readonly string[], more: Partial<EngineInput> = {}, answers: EngineAnswers = {}) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), { ...input, ...more }, answers, zlibUnzip);
type Reading = ReturnType<typeof read>;

const HEADER = "Date;Description;Amount;Balance";
/** A statement of one operation a date, with a running balance that proves the amounts. */
const statement = (dates: readonly string[], header = HEADER) => {
  let balance = 1000;
  const amounts = [-10, -5, 100, -20, -7, 15, -3, -8];
  return [
    header,
    ";Opening balance;;1000.00",
    ...dates.map((date, i) => {
      const amount = amounts[i % amounts.length]!;
      balance += amount;
      return `${date};Shop ${i};${amount.toFixed(2)};${balance.toFixed(2)}`;
    }),
  ];
};
const datesOf = (reading: Reading) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.date));
const marksOf = (reading: Reading) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.marks));
const asked = (reading: Reading) => reading.open.map((field) => field.field);
const yearField = (reading: Reading) => reading.open.find((field) => field.field === "year");
const offered = (reading: Reading) =>
  (yearField(reading)?.variants ?? []).map((variant) => Object.values(variant.answers.tables!)[0]!.year);
/** The answer as a variant of the question gives it. */
const answer = (reading: Reading, year: number): EngineAnswers =>
  yearField(reading)!.variants.find((variant) => Object.values(variant.answers.tables!)[0]!.year === year)!
    .answers;

const JUNE = "Period: 01.06.2026 - 30.06.2026";
const NEW_YEAR = "Period: 15.12.2025 - 14.01.2026";
const eight = (write: (day: number) => string) => Array.from({ length: 8 }, (_, i) => write(i + 13));
const two = (n: number) => String(n).padStart(2, "0");
const june = Array.from({ length: 8 }, (_, i) => `2026-06-${two(13 + i)}`);

const WRITINGS: readonly (readonly [string, (day: number) => string])[] = [
  ["13.06", (day) => `${day}.06`],
  ["13.06.", (day) => `${day}.06.`],
  ["13/06", (day) => `${day}/06`],
  ["13 Jun", (day) => `${day} Jun`],
  ["Jun 13", (day) => `Jun ${day}`],
  ["13 черв.", (day) => `${day} черв.`],
  ["13 червня", (day) => `${day} червня`],
];

describe("ENG-04@engine FR 5: dates without a year are read", () => {
  it.each(WRITINGS)(
    "ENG-04@engine FR 5: «%s» takes the year of the period, no question of it",
    (_, write) => {
      const reading = read([JUNE, ...statement(eight(write))]);
      expect(datesOf(reading)).toEqual(june);
      expect(asked(reading)).not.toContain("year");
      expect(asked(reading)).not.toContain("date-order");
      expect(marksOf(reading)).toEqual(Array(8).fill([]));
    },
  );

  it.each([
    ["2 бер.", "2026-03-02"],
    ["2 Mar.", "2026-03-02"],
    ["Mar. 2", "2026-03-02"],
  ])("ENG-04@engine FR 1: «%s» ends in a month's name, not in the word «year»", (written, date) => {
    const reading = read([
      "Period: 01.03.2026 - 31.03.2026",
      ...statement(Array.from({ length: 8 }, () => written)),
    ]);
    expect(datesOf(reading)).toEqual(Array(8).fill(date));
  });

  it.each([
    ["13.12", (day: number, month: number) => `${two(day)}.${two(month)}`],
    ["Dec 13", (day: number, month: number) => `${month === 12 ? "Dec" : "Jan"} ${day}`],
    ["13 груд.", (day: number, month: number) => `${day} ${month === 12 ? "груд." : "січ."}`],
  ])("ENG-04@engine edge case 1: «%s» over New Year, December 2025 and January 2026", (_, write) => {
    const written = [
      ...[20, 22, 28, 31].map((day) => write(day, 12)),
      ...[3, 5, 9, 13].map((day) => write(day, 1)),
    ];
    const reading = read([NEW_YEAR, ...statement(written)], { uploadedOn: "2026-01-20" });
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
    expect(asked(reading)).not.toContain("year");
  });

  it("ENG-04@engine FR 1, FR 2: day and month that read both ways without a year are asked", () => {
    const reading = read(statement(Array.from({ length: 8 }, (_, i) => `${two(i + 1)}.06`)));
    expect(asked(reading)).toContain("date-order");
    const order = reading.open.find((field) => field.field === "date-order")!;
    expect(order.variants.length).toBeGreaterThan(1);
    const then = read(
      statement(Array.from({ length: 8 }, (_, i) => `${two(i + 1)}.06`)),
      {},
      order.variants[0]!.answers,
    );
    expect(asked(then)).not.toContain("date-order");
    expect(asked(then)).toContain("year");
  });

  it("ENG-04@engine FR 5: every date a period gives lies in it", () => {
    for (let start = 0; start < 365; start += 29) {
      const from = new Date(Date.UTC(2025, 0, 1 + start));
      const days = Array.from({ length: 8 }, (_, i) => new Date(from.getTime() + i * 4 * 86_400_000));
      const local = (date: Date) => date.toISOString().slice(0, 10).split("-").reverse().join(".");
      const reading = read(
        [
          `Period: ${local(from)} - ${local(days.at(-1)!)}`,
          ...statement(days.map((day) => local(day).slice(0, 5))),
        ],
        { uploadedOn: "2026-03-01" },
      );
      if (asked(reading).includes("date-order")) continue;
      expect(datesOf(reading)).toEqual(days.map((day) => day.toISOString().slice(0, 10)));
    }
  });
});

describe("ENG-04@engine FR 5: the year is asked where the file does not tell it", () => {
  const lines = statement(eight((day) => `${day}.06`));

  it("ENG-04@engine FR 5: no period: one question with an example and years, the answer finishes the file", () => {
    const reading = read(lines);
    expect(reading.open.filter((field) => field.field === "year")).toHaveLength(1);
    expect(offered(reading)).toEqual([2026, 2025]);
    const field = yearField(reading)!;
    // The example is the row of the latest date; a variant shows that date whole.
    expect(field.variants[0]!.reads).toEqual([
      expect.objectContaining({ record: field.example, date: "2026-06-20" }),
    ]);
    const done = read(lines, {}, answer(reading, 2026));
    expect(datesOf(done)).toEqual(june);
    expect(asked(done)).not.toContain("year");
    expect(marksOf(done)).toEqual(Array(8).fill([]));
  });

  it("ENG-04@engine FR 3: a year the person named is not asked about a second time", () => {
    const done = read(
      lines,
      {},
      { tables: { [Object.keys(answer(read(lines), 2026).tables!)[0]!]: { year: 2015 } } },
    );
    expect(datesOf(done)[0]).toBe("2015-06-13");
    expect(asked(done)).not.toContain("old-year");
    expect(asked(done)).not.toContain("year");
  });

  it("ENG-04@engine FR 5: the answer given once reads the same file again the same way", () => {
    const first = answer(read(lines), 2025);
    const again = read(lines, {}, first);
    expect(datesOf(again)).toEqual(datesOf(read(lines, {}, first)));
    expect(datesOf(again)[0]).toBe("2025-06-13");
    expect(asked(again)).not.toContain("year");
  });

  it("ENG-04@engine FR 5: a period of more than a year leaves two years for a date, so it is asked", () => {
    const reading = read(["Period: 01.01.2025 - 30.06.2026", ...lines]);
    expect(datesOf(reading)).toEqual([]);
    expect(offered(reading)).toEqual([2026, 2025]);
    expect(datesOf(read(["Period: 01.01.2025 - 30.06.2026", ...lines], {}, answer(reading, 2025)))[0]).toBe(
      "2025-06-13",
    );
  });

  it("ENG-04@engine FR 5: a date in no year of the period is asked, the others keep the period's", () => {
    const reading = read([JUNE, ...statement([...eight((day) => `${day}.06`).slice(0, 7), "25.04"])]);
    expect(offered(reading)).toEqual([2026, 2025]);
    const done = read(
      [JUNE, ...statement([...eight((day) => `${day}.06`).slice(0, 7), "25.04"])],
      {},
      answer(reading, 2026),
    );
    expect(datesOf(done)).toEqual([...june.slice(0, 7), "2026-04-25"]);
  });

  it("ENG-04@engine FR 5: the years offered leave no date after the upload", () => {
    expect(offered(read(lines, { uploadedOn: "2026-03-01" }))).toEqual([2025]);
  });

  it("ENG-04@engine FR 3, FR 5: a date of the day after the upload is no date after it", () => {
    const written = ["25.12", "26.12", "27.12", "28.12", "29.12", "30.12", "31.12", "02.01"];
    const upload = { uploadedOn: "2026-01-01" };
    const reading = read(statement(written), upload);
    expect(offered(reading)).toEqual([2026, 2025]);
    expect(datesOf(read(statement(written), upload, answer(reading, 2026)))).toEqual([
      ...Array.from({ length: 7 }, (_, i) => `2025-12-${25 + i}`),
      "2026-01-02",
    ]);
  });

  it("ENG-04@engine FR 5: a payment planned after the upload still gets years to choose", () => {
    const planned = statement(["13.06", "14.06", "15.06", "16.06", "17.06", "18.06", "19.06", "15.07"]);
    expect(offered(read(planned, { uploadedOn: "2026-06-20" }))).toEqual([2025]);
  });

  it("ENG-04@engine FR 6: 29.02 is of a leap year only, never of 1 March", () => {
    const leap = statement(["22.02", "23.02", "24.02", "25.02", "26.02", "27.02", "28.02", "29.02"]);
    const reading = read(leap);
    expect(offered(reading)).toEqual([2024, 2020]);
    expect(datesOf(read(leap, {}, answer(reading, 2024))).at(-1)).toBe("2024-02-29");
    const table = Object.keys(answer(reading, 2024).tables!)[0]!;
    const wrong = read(leap, {}, { tables: { [table]: { year: 2025 } } });
    expect(datesOf(wrong)).not.toContain("2025-03-01");
    expect(datesOf(wrong)).not.toContain("2025-02-29");
  });
});

describe("ENG-04@engine FR 5: the answer names the year of the latest date", () => {
  const rising = ["20.12", "22.12", "28.12", "31.12", "03.01", "05.01", "09.01", "13.01"];
  const risen = [
    "2025-12-20",
    "2025-12-22",
    "2025-12-28",
    "2025-12-31",
    "2026-01-03",
    "2026-01-05",
    "2026-01-09",
    "2026-01-13",
  ];
  const upload = { uploadedOn: "2026-01-20" };

  it.each([
    ["oldest first", rising, risen],
    ["newest first", [...rising].reverse(), [...risen].reverse()],
    [
      "with a late posting",
      ["20.12", "22.12", "28.12", "03.01", "31.12", "05.01", "09.01", "13.01"],
      ["2025-12-20", "2025-12-22", "2025-12-28", "2026-01-03", "2025-12-31", ...risen.slice(5)],
    ],
  ])("ENG-04@engine edge case 1: no period, rows %s: December stands a year before", (_, written, dates) => {
    const reading = read(statement(written), upload);
    expect(offered(reading)).toEqual([2026, 2025]);
    // Two example rows: one of each side of New Year.
    expect(yearField(reading)!.variants[0]!.reads).toHaveLength(2);
    const done = read(statement(written), upload, answer(reading, 2026));
    expect(datesOf(done)).toEqual(dates);
    expect(marksOf(done)).toEqual(Array(8).fill([]));
  });

  it("ENG-04@engine FR 5: rows months apart do not tell which year is earlier: one year, and marked", () => {
    const written = ["20.11", "22.11", "28.11", "30.11", "03.03", "05.03", "09.03", "13.03"];
    const reading = read(statement(written), upload);
    const done = read(statement(written), upload, answer(reading, 2025));
    expect(datesOf(done).map((date) => date!.slice(0, 4))).toEqual(Array(8).fill("2025"));
    expect(marksOf(done)).toEqual(Array(8).fill(["year-doubtful"]));
  });
});

describe("ENG-04@engine FR 5: a long gap inside one year is not New Year", () => {
  const upload = { uploadedOn: "2026-07-01" };
  const gap = ["10.01", "15.01", "20.01", "25.01", "20.12", "22.12", "28.12", "29.12"];

  it.each([
    ["oldest first", gap],
    ["newest first", [...gap].reverse()],
  ])("ENG-04@engine FR 5: January and December of one year, %s: one year, and marked", (_, written) => {
    const reading = read(statement(written), upload);
    expect(offered(reading)).toContain(2025);
    const done = read(statement(written), upload, answer(reading, 2025));
    expect(datesOf(done)).toEqual(written.map((date) => `2025-${date.split(".").reverse().join("-")}`));
    expect(marksOf(done)).toEqual(Array(8).fill(["year-doubtful"]));
  });

  it("ENG-04@engine FR 5: rows that run over a whole year are marked", () => {
    const monthly = Array.from({ length: 14 }, (_, i) => `15.${two((i % 12) + 1)}`);
    const reading = read(statement(monthly), upload);
    const done = read(statement(monthly), upload, answer(reading, 2025));
    expect(marksOf(done)).toEqual(Array(14).fill(["year-doubtful"]));
  });
});

describe("ENG-04@engine FR 5: rows out of order do not hide New Year", () => {
  it.each([
    ["a row out of order", ["20.12", "22.12", "21.12", "31.12", "03.01", "05.01", "09.01", "13.01"]],
    [
      "a row of December among January",
      ["02.01", "31.12", "03.01", "05.01", "07.01", "09.01", "11.01", "13.01"],
    ],
  ])("ENG-04@engine FR 5: %s: December stands a year before, no mark", (_, written) => {
    const upload = { uploadedOn: "2026-02-01" };
    const done = read(statement(written), upload, answer(read(statement(written), upload), 2026));
    expect(datesOf(done)).toEqual(
      written.map((date) => {
        const [day, month] = date.split(".");
        return `${month === "12" ? 2025 : 2026}-${month}-${day}`;
      }),
    );
    expect(marksOf(done)).toEqual(Array(8).fill([]));
  });

  it("ENG-04@engine FR 3, FR 5: a date two days after the upload is after it", () => {
    const written = ["14.06", "15.06", "16.06", "17.06", "18.06", "19.06", "20.06", "22.06"];
    expect(offered(read(statement(written), { uploadedOn: "2026-06-20" }))).toEqual([2025]);
  });
});

describe("ENG-04@engine FR 5: figures with a point are not dates", () => {
  const figures = eight((day) => `${day}.05`).map((figure) => figure.replace(/^\d+/, "12"));
  const written = eight((day) => `${day}.06.2026`);
  const noDates = (name: string, cells: readonly string[]) => {
    const [header, opening, ...rows] = statement(written);
    const reading = read([`${header};${name}`, `${opening};`, ...rows.map((row, i) => `${row};${cells[i]}`)]);
    expect(datesOf(reading)).toEqual(june);
    expect(asked(reading)).not.toContain("year");
    expect(asked(reading)).not.toContain("primary-date");
  };

  it.each(["Price", "Quantity", "Час", "Time", "Version", "Курс", "Amount"])(
    "ENG-04@engine FR 1: a column «%s» of «12.05» stays no date",
    (name) => noDates(name, figures),
  );

  it("ENG-04@engine FR 1: a description such as «May 1» is no date", () => {
    const [header, ...rows] = statement(written);
    const reading = read([
      header!,
      rows[0]!,
      ...rows.slice(1).map((row, i) => row.replace(`Shop ${i}`, `May ${i + 1}`)),
    ]);
    expect(datesOf(reading)).toEqual(june);
    expect(asked(reading)).not.toContain("year");
    expect(asked(reading)).not.toContain("primary-date");
  });

  it("ENG-04@engine FR 1: money under a header that names a date stays money", () => {
    const reading = read([
      "Date;Description;Value date amount;Balance",
      ...statement(eight((day) => `${day}.06.2026`)).slice(1),
    ]);
    expect(datesOf(reading)).toEqual(june);
  });

  it.each([
    ["a number no month has", ["12.05", "12.50", "13.75", "19.99"]],
    ["one digit after the point", ["12.5", "13.6", "14.5", "15.5"]],
    ["both orders broken", ["13.05", "05.13", "14.05", "05.14"]],
  ])("ENG-04@engine FR 1: figures under «Date» with %s are no dates", (_, cells) => {
    const reading = read(["Date;Description;Amount", ...cells.map((cell, i) => `${cell};Shop ${i};-2.00`)]);
    expect(asked(reading)).not.toContain("year");
  });

  it("ENG-04@engine FR 5: long columns and long cells are read in linear time", () => {
    const many = Array.from({ length: 4000 }, (_, i) => `Jun ${(i % 28) + 1};Shop ${i};-1.00`);
    const started = performance.now();
    read([JUNE, "Date;Description;Amount", ...many]);
    read([JUNE, "Date;Description;Amount", ...many.map((row) => `${"1".repeat(400)}.${row}`)]);
    read(["Date;Description;Amount", ...many]);
    expect(performance.now() - started).toBeLessThan(30_000);
  });
});

describe("ENG-04@engine FR 5: a year is offered only where it dates every column", () => {
  it("ENG-04@engine FR 6: 29.02 in the second date column leaves leap years only", () => {
    const [, ...rows] = statement(Array.from({ length: 8 }, (_, i) => `${21 + i}.02`));
    const lines = [
      "Date;Booking date;Description;Amount;Balance",
      ...rows.map((row, i) => (i === 0 ? `;${row}` : row.replace(";", `;${i === 7 ? 29 : 21 + i}.02;`))),
    ];
    expect(offered(read(lines))).toEqual([2024, 2020]);
  });
});
