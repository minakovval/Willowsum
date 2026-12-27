// What one `Work` keeps between searches is never handed to a search under other answers. Every file here is invented.
import { describe, expect, it } from "vitest";

import { input, lines, search } from "./fixtures.test-helper.ts";
import { besideOf } from "./roles.ts";
import { newWork, searchTable, type TableAnswers } from "./search.ts";

/** Days and months that read both ways. */
const EITHER_WAY = lines(
  "Date;Payee;Amount",
  "01/02/2026;A;-10,00",
  "03/04/2026;B;-5,00",
  "05/06/2026;C;-7,00",
);
/** No year anywhere. */
const YEARLESS = lines("Date;Payee;Amount", "13.05.;A;-10,00", "14.05.;B;-5,00", "15.05.;C;-7,00");
const TWO_DATES = lines(
  "Date;Posted;Payee;Amount",
  "13.05.2026;15.05.2026;A;-10,00",
  "14.05.2026;18.05.2026;B;-5,00",
  "19.05.2026;21.05.2026;C;-7,00",
);

const CASES: readonly (readonly [string, string[][], Partial<TableAnswers>, Partial<TableAnswers>])[] = [
  ["date order", EITHER_WAY, { dateOrder: "dmy" }, { dateOrder: "mdy" }],
  ["year", YEARLESS, { year: 2025 }, { year: 2026 }],
  ["primary date", TWO_DATES, { primaryDate: 0 }, { primaryDate: 1 }],
];

describe("ENG-06@engine FR 11: a kept part of a search", () => {
  it.each(CASES)("ENG-06@engine FR 11: another %s reads as with a fresh work", (_, cells, one, other) => {
    const answered = (own: Partial<TableAnswers>) => {
      const table = input(cells).table.firstRecord;
      return { answers: { ...own, table } };
    };
    const work = newWork();
    const first = searchTable(input(cells, answered(one)), work);
    const second = searchTable(input(cells, answered(other)), work);
    expect(first).toEqual(search(cells, answered(one)));
    expect(second).toEqual(search(cells, answered(other)));
    expect(second.mainDates?.dates).not.toEqual(first.mainDates?.dates);
  });

  it.each(["", "12", "-5,00", "+1 250.00", "1\u00a0250,00", "13.05.2026"])(
    "ENG-06@engine FR 1: digits and marks alone, «%s», print no currency",
    (cell) => expect(besideOf(cell)).toBeNull(),
  );

  it.each([
    ["12.50 EUR", "EUR"],
    ["-5,00 грн", "грн"],
    ["€ 3,00", "€"],
  ])("ENG-06@engine FR 1: «%s» prints %s", (cell, code) => expect(besideOf(cell)).toBe(code));
});
