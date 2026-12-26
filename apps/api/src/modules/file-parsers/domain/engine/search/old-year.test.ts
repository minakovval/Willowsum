// A file of another calendar may print a year that is 7 or 8 behind: the year of an old file is asked, never converted.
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
    ["26.12.2020", false],
    ["25.12.2020", true],
  ])("ENG-04@engine, edge case 11: exactly 6 years is not asked, one day more is (%s)", (last, ask) => {
    const result = search(
      file([
        "13.11.2020",
        "14.11.2020",
        "15.11.2020",
        "16.11.2020",
        "17.11.2020",
        "18.11.2020",
        "25.11.2020",
        last,
      ]),
      uploaded,
    );
    expect(asked(result).length).toBe(ask ? 1 : 0);
  });

  it("ENG-04@engine, edge case 11: the upload date alone sets the bound", () => {
    expect(openFields(search(file(OLD), { uploadedOn: "2024-03-28" }))).toEqual([]);
    expect(openFields(search(file(OLD), { uploadedOn: "2024-03-29" }))).toEqual(["old-year"]);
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
});
