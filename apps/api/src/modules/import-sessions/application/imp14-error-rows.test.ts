import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { errorRowsOf } from "./error-file.ts";
import type { FilePlan } from "./review.ts";

/** IMP-14@PoC FR 1, AC1: which rows go to the error file. In memory; synthetic rows. */
const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent =>
  ({
    row,
    date: "2026-03-15",
    valueDate: null,
    currency: "EUR",
    legs: [{ amount: "-1.50", currency: "EUR" }],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: `Синтетичний рядок ${row}`,
    counterparty: null,
    reference: null,
    currencyMark: null,
    flags: [],
    ...over,
  }) as StatementEvent;

const plan = (excluded: number[]): FilePlan => ({
  fileId: "f",
  balance: null,
  excluded,
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
});
const review = { accountCurrency: "EUR", checks: {} } as never;

describe("IMP-14@PoC FR 1: the rows of the error file", () => {
  it("IMP-14@PoC AC1: of 120 rows with 3 non-numeric amounts exactly those 3 are listed, with their numbers and the reason", () => {
    const events = Array.from({ length: 120 }, (_, i) =>
      [10, 57, 101].includes(i + 1) ? event(i + 1, { legs: [], flags: ["amount-unreadable"] }) : event(i + 1),
    );
    const rows = errorRowsOf(events, plan([10, 57, 101]), review);
    expect(rows.map((r) => [r.row, r.reason, r.amount])).toEqual([
      [10, "unreadable", null],
      [57, "unreadable", null],
      [101, "unreadable", null],
    ]);
  });

  it("IMP-14@PoC FR 1: a row the person excluded that could be written (a total, a duplicate) is not an error", () => {
    const rows = errorRowsOf([event(1), event(2)], plan([1, 2]), review);
    expect(rows).toEqual([]);
  });

  it("IMP-14@PoC FR 1: an unreadable date is its own reason; the values go as the parse holds them", () => {
    const [row] = errorRowsOf([event(4, { date: null, balance: "12.00" })], plan([]), review);
    expect(row).toMatchObject({
      row: 4,
      reason: "date-unreadable",
      amount: "-1.50",
      currency: "EUR",
      balance: "12.00",
    });
  });

  it("IMP-14@PoC FR 1: a row the bank marked «Невдала» is no error row (counted apart, IMP-01 FR 16)", () => {
    expect(errorRowsOf([event(1, { legs: [], bankStatus: "failed" })], plan([]), review)).toEqual([]);
  });
});
