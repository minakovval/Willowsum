// A file of another calendar may print a year that is 7 or 8 behind: the year of an old file is asked, never converted.
// A year written with four digits from 1970 on is asked only when it is more than 7 and at most 9 years back.
// Synthetic data only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, input, lines, money, openFields, search } from "./fixtures.test-helper.ts";
import type { OpenField, SearchInput, SearchResult } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const HEADER = "Date; Text; Amount; Balance";

/** A statement of these date texts, oldest first. */
function file(dates: readonly string[]): string[][] {
  let balance = 100_000;
  const rows = dates.map((date, i) => {
    const amount = AMOUNTS[i]!;
    balance += amount;
    return `${date}; Shop ${String.fromCharCode(65 + i)}; ${money(amount)}; ${money(balance)}`;
  });
  return lines(HEADER, ...rows);
}

const asked = (result: SearchResult) =>
  result.open.flatMap((open) => (open.field === "old-year" ? [open] : []));

const OLD = [
  "03.01.2018",
  "09.01.2018",
  "13.01.2018",
  "25.01.2018",
  "14.02.2018",
  "27.02.2018",
  "15.03.2018",
  "28.03.2018",
];
const uploaded: Partial<SearchInput> = { uploadedOn: "2026-12-26" };
/** Two digits of a year leave the order of a date open: here the person has answered it. */
const ORDER = { table: 1, dateOrder: "dmy" } as const;
const ordered: Partial<SearchInput> = { ...uploaded, answers: ORDER };

const expected: Extract<OpenField, { field: "old-year" }> = {
  field: "old-year",
  column: 0,
  record: 8,
  date: "2018-03-28",
  year: 2018,
};

describe("a year more than 6 years back", () => {
  it("ENG-04@engine, edge case 10: one question for a file of many rows, with its latest date", () => {
    const result = search(file(OLD), uploaded);
    expect(result.open).toEqual([expected]);
    // Nothing is converted: the dates are the written ones.
    expect(result.reading!.operations.map((o) => o.date)).toEqual([
      "2018-01-03",
      "2018-01-09",
      "2018-01-13",
      "2018-01-25",
      "2018-02-14",
      "2018-02-27",
      "2018-03-15",
      "2018-03-28",
    ]);
  });

  it("ENG-04@engine, edge case 10: newest first, the example is still the latest date", () => {
    const cells = [file(OLD)[0]!, ...file(OLD).slice(1).reverse()];
    expect(asked(search(cells, uploaded))).toEqual([{ ...expected, record: 1 }]);
  });

  it("ENG-04@engine, edge case 10: the period of the header is no proof of the year", () => {
    const result = search(file(OLD), { ...uploaded, period: ["01.01.2018", "31.03.2018"] });
    expect(openFields(result)).toEqual(["old-year"]);
  });

  it("ENG-04@engine, edge case 10: the card shows the question, the search is not settled", () => {
    const shown = readingsToShow(input(file(OLD), uploaded));
    expect(shown.kind).toBe("fields");
    if (shown.kind !== "fields") return;
    expect(shown.fields.map((field) => field.field)).toEqual(["old-year"]);
    const [variant, ...others] = shown.fields[0]!.variants;
    expect(others).toEqual([]);
    expect(variant!.answers).toEqual({ table: 1, oldYear: 2018 });
    expect(variant!.left).toEqual([]);
  });

  it("ENG-04@engine, edge case 10: beside another question it stays for the person to answer", () => {
    const shown = readingsToShow(
      input(
        file([
          "03.04.2018",
          "05.04.2018",
          "05.06.2018",
          "07.06.2018",
          "07.08.2018",
          "08.08.2018",
          "09.09.2018",
          "10.09.2018",
        ]),
        uploaded,
      ),
    );
    expect(shown.kind).toBe("rows");
    if (shown.kind !== "rows") return;
    for (const variant of shown.variants) {
      expect(variant.answers.oldYear).toBeUndefined();
      expect(variant.left.map((field) => field.field)).toContain("old-year");
    }
  });

  it("ENG-04@engine, edge case 11: «the year is right» lets the file pass with nothing else changed", () => {
    const before = search(file(OLD), uploaded);
    const after = search(file(OLD), { ...uploaded, answers: { table: 1, oldYear: 2018 } });
    expect(after.open).toEqual([]);
    expect({ ...after, open: [] }).toEqual({ ...before, open: [] });
    const shown = readingsToShow(input(file(OLD), { ...uploaded, answers: { table: 1, oldYear: 2018 } }));
    expect(shown.kind).toBe("settled");
  });

  it("ENG-04@engine, edge case 11: an answer about another year closes nothing", () => {
    const result = search(file(OLD), { ...uploaded, answers: { table: 1, oldYear: 2017 } });
    expect(asked(result)).toEqual([expected]);
  });

  it("ENG-04@engine, edge case 11: an archive of years with a date within 6 years is not asked", () => {
    const result = search(
      file([
        "13.01.2015",
        "25.02.2015",
        "14.03.2016",
        "27.04.2017",
        "13.05.2018",
        "25.06.2019",
        "14.07.2020",
        "27.04.2022",
      ]),
      uploaded,
    );
    expect(openFields(result)).toEqual([]);
  });

  it.each([
    ["26.12.20", false],
    ["25.12.20", true],
  ])("ENG-04@engine, edge case 11: exactly 6 years is not asked, one day more is (%s)", (last, ask) => {
    const result = search(
      file(["13.11.20", "14.11.20", "15.11.20", "16.11.20", "17.11.20", "18.11.20", "25.11.20", last]),
      ordered,
    );
    expect(asked(result).length).toBe(ask ? 1 : 0);
  });

  it("ENG-04@engine, edge case 11: the upload date alone sets the bound", () => {
    expect(openFields(search(file(OLD), { uploadedOn: "2025-03-28" }))).toEqual([]);
    expect(openFields(search(file(OLD), { uploadedOn: "2025-03-29" }))).toEqual(["old-year"]);
  });

  it("ENG-04@engine, edge case 11: a year of two digits is asked the same way", () => {
    const result = search(
      file(["13.01.18", "25.01.18", "28.01.18", "29.01.18", "30.01.18", "31.01.18", "14.02.18", "27.02.18"]),
      { ...uploaded, answers: { table: 1, dateOrder: "dmy" } },
    );
    expect(asked(result)).toMatchObject([{ date: "2018-02-27", year: 2018 }]);
  });

  it("ENG-04@engine, edge case 10: a date after the upload does not hide the old year of the others", () => {
    const result = search(file([...OLD, "15.03.2062"]), uploaded);
    expect(asked(result)).toEqual([expected]);
  });

  it("ENG-04@engine, edge case 10: a total line with a recent date does not hide the old year", () => {
    const cells = [...file(OLD), ["26.12.2026", "Total", "", "700,00"]];
    const answers = { table: 1, roles: { amount: 2, balance: 3 } };
    const result = search(cells, { ...uploaded, answers });
    expect(result.reading!.operations.map((o) => o.record)).not.toContain(9);
    expect(asked(result)).toMatchObject([{ date: "2018-03-28" }]);
  });

  it("ENG-04@engine, edge case 11: the year the person gave for dates without one is not asked again", () => {
    const cells = file(["13 Jan", "25 Jan", "28 Jan", "29 Jan", "14 Feb", "27 Feb", "15 Mar", "28 Mar"]);
    const result = search(cells, { ...uploaded, answers: { table: 1, year: 2018 } });
    expect(result.mainDates).not.toBeNull();
    expect(asked(result)).toEqual([]);
  });

  it("ENG-04@engine, edge case 10: dates without a year under a period of an old year are asked", () => {
    const cells = file(["13 Jan", "25 Jan", "28 Jan", "29 Jan", "14 Feb", "27 Feb", "15 Mar", "28 Mar"]);
    const result = search(cells, { ...uploaded, period: ["01.01.2018", "31.03.2018"] });
    expect(openFields(result)).toEqual(["old-year"]);
  });

  const still = (text: string, amount: string) => [...file(OLD), ["26.12.2026", text, amount, "1 007,00"]];
  const balanceOf = (cells: string[][]) => cells.at(-1)![3]!;

  it.each(["Fee", "Balance"])(
    "ENG-04@engine edge case 10: a recent «%s» line of 0,00 moves no money and hides no old year",
    (text) => {
      const cells = [...file(OLD), ["26.12.2026", text, "0,00", balanceOf(file(OLD))]];
      expect(asked(search(cells, uploaded))).toEqual([expected]);
    },
  );

  it("ENG-04@engine edge case 10: a recent line of 0,00 is no witness while the amount is open", () => {
    const cells = lines("Date; Text; Xa; Yb", "13.01.2018; a; 12,00; 5,00", "14.02.2018; b; 14,00; 6,00");
    const recent = [...cells, ["26.12.2026", "Fee", "0,00", "0,00"]];
    const result = search(recent, uploaded);
    expect(result.amount).toBeNull();
    expect(asked(result)).toMatchObject([{ date: "2018-02-14" }]);
  });

  it("ENG-04@engine edge case 11: a recent row of a fee alone moves money", () => {
    const rows = file(OLD)
      .slice(1)
      .map((row) => [...row.slice(0, 3), "0,00", row[3]!]);
    const header = ["Date", "Text", "Amount", "Fee", "Balance"];
    const cells = [header, ...rows, ["26.12.2026", "Charge", "0,00", "1,50", "1307,31"]];
    expect(balanceOf(file(OLD))).toBe("1308,81");
    expect(asked(search(cells, uploaded))).toEqual([]);
  });

  it("ENG-04@engine edge case 10: a recent date on a row without an amount hides no old year", () => {
    const answers = { table: 1, roles: { amount: 2, balance: 3 } };
    const result = search(still("Note", ""), { ...uploaded, answers });
    expect(asked(result)).toMatchObject([{ date: "2018-03-28" }]);
  });

  it.each(["Declined", "Pending"])("ENG-04@engine edge case 11: a recent row set aside as «%s»", (state) => {
    const rows = file(OLD)
      .slice(1)
      .map((row) => [...row, "Completed"]);
    const last = balanceOf(file(OLD));
    const header = ["Date", "Text", "Amount", "Balance", "Status"];
    const cells = [header, ...rows, ["26.12.2026", "Shop Z", "-5,00", last, state]];
    const answers = { table: 1, roles: { amount: 2, balance: 3 } };
    const result = search(cells, { ...uploaded, answers });
    expect(asked(result)).toMatchObject([{ date: "2018-03-28" }]);
  });

  it("ENG-04@engine edge case 10: a named year does not hide the old year that is printed", () => {
    const yearless = ["13 Jan", "25 Jan", "28 Jan", "29 Jan", "14 Feb", "27 Feb", "15 Mar"];
    const cells = file([...yearless, "28 Mar 2018"]);
    const answers = { table: 1, year: 2026 };
    const result = search(cells, { ...uploaded, answers });
    expect(asked(result)).toEqual([expected]);
    expect(asked(search(cells, { ...uploaded, answers: { ...answers, oldYear: 2018 } }))).toEqual([]);
  });

  it("ENG-04@engine edge case 11: a recent printed year beside a named one is not asked", () => {
    const cells = file(["13 Jan", "25 Jan", "28 Jan", "29 Jan", "14 Feb", "27 Feb", "15 Mar", "28 Mar 2025"]);
    expect(asked(search(cells, { ...uploaded, answers: { table: 1, year: 2018 } }))).toEqual([]);
  });

  it("ENG-04@engine edge case 11: recent rows with 0,00 in an extra column are not an old year", () => {
    const cells = lines(
      "Date; Text; Amount; Discount; Balance",
      "13.01.2018; a; -12,00; 1,00; 988,00",
      "14.02.2018; b; -20,00; 2,00; 968,00",
      "13.03.2026; c; -8,00; 0,00; 960,00",
      "14.04.2026; d; -9,00; 0,00; 951,00",
    );
    const result = search(cells, uploaded);
    expect(result.amount).toBeNull();
    expect(asked(result)).toEqual([]);
  });

  it("ENG-04@engine edge case 10: rows of money all dated after the upload hide no old year of another row", () => {
    const cells = lines(
      "Date; Text; Amount; Balance",
      "13.01.2062; Shop A; -12,00; 988,00",
      "14.02.2062; Shop B; -20,00; 968,00",
      "28.03.2018; Fee; 0,00; 968,00",
      "15.03.2062; Shop C; 8,50; 976,50",
    );
    const answers = { table: 1, roles: { amount: 2, balance: 3 } };
    expect(asked(search(cells, { ...uploaded, answers }))).toMatchObject([{ date: "2018-03-28" }]);
  });

  /** Eight rows whose latest date is `last`, all written as given. */
  const ending = (last: string) => {
    const year = Number(last.slice(6)) - 1;
    return file([
      ...["13.01.", "14.01.", "15.01.", "16.01.", "17.01.", "18.01.", "19.01."].map((day) => day + year),
      last,
    ]);
  };

  it.each([
    ["26.12.2019", 0],
    ["25.12.2019", 1],
    ["26.12.2017", 1],
    ["25.12.2017", 0],
  ])("ENG-04@engine, edge case 12: four digits are asked beyond 7 years and up to 9 (%s)", (last, count) => {
    expect(asked(search(ending(last), uploaded)).length).toBe(count);
  });

  it.each(["26.12.2017", "25.12.2019"])(
    "ENG-04@engine, edge case 12: «the year is right» closes the question of the window (%s)",
    (last) => {
      const oldYear = Number(last.slice(6));
      const after = search(ending(last), { ...uploaded, answers: { table: 1, oldYear } });
      expect(after.open).toEqual([]);
    },
  );

  it("ENG-04@engine, edge case 13: four digits outside the window are not asked, with a period or without", () => {
    const cells = file(OLD.map((date) => date.replace("2018", "2015")));
    for (const more of [{}, { period: ["01.01.2015", "31.03.2015"] as const }]) {
      const result = search(cells, { ...uploaded, ...more });
      expect(result.open).toEqual([]);
      expect(result.reading!.operations.at(-1)!.date).toBe("2015-03-28");
      expect(readingsToShow(input(cells, { ...uploaded, ...more })).kind).toBe("settled");
    }
  });

  it("ENG-04@engine, edge case 13: a stored «the year is right» about such a file is read, and changes nothing", () => {
    const cells = file(OLD.map((date) => date.replace("2018", "2015")));
    const answered = search(cells, { ...uploaded, answers: { table: 1, oldYear: 2015 } });
    expect(answered).toEqual(search(cells, uploaded));
  });

  it.each([
    ["31.12.1969", 1],
    ["01.01.1970", 0],
  ])(
    "ENG-04@engine, edge case 14: before 1970 four digits are asked however far back (%s)",
    (last, count) => {
      const cells = file([
        "13.11.1969",
        "14.11.1969",
        "15.11.1969",
        "16.11.1969",
        "17.11.1969",
        "18.11.1969",
        last,
      ]);
      expect(asked(search(cells, uploaded)).length).toBe(count);
    },
  );

  it.each([
    [["13.01.20", "14.02.20", "28.03.2020"], 0],
    [["13.01.2020", "14.02.2020", "28.03.20"], 1],
  ])("ENG-04@engine, edge case 15: the latest date decides how the year is written (%j)", (dates, count) => {
    expect(asked(search(file(dates), uploaded)).length).toBe(count);
  });

  it.each([
    [["28.03.2020", "28.03.20"], 3],
    [["28.03.20", "28.03.2020"], 2],
  ])("ENG-04@engine, edge case 15: one latest date written both ways is asked (%j)", (last, record) => {
    const result = search(file(["13.01.2020", ...last]), uploaded);
    expect(asked(result)).toMatchObject([{ date: "2020-03-28", record }]);
  });
});
