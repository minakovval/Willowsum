import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { errorRowsOf } from "./error-file.ts";
import type { FilePlan } from "./review.ts";

/** IMP-14@poc FR 1, AC1: which rows go to the error file. In memory; synthetic rows. */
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
const review = { accountId: "a", accountCurrency: "EUR", checks: {} } as never;
const none: ReadonlyMap<string, string> = new Map();

describe("IMP-14@poc FR 1: the rows of the error file", () => {
  it("IMP-14@poc AC1: of 120 rows with 3 non-numeric amounts exactly those 3 are listed, with their numbers and the reason", () => {
    const events = Array.from({ length: 120 }, (_, i) =>
      [10, 57, 101].includes(i + 1) ? event(i + 1, { legs: [], flags: ["amount-unreadable"] }) : event(i + 1),
    );
    const rows = errorRowsOf(events, plan([10, 57, 101]), review, none, []);
    expect(rows.map((r) => [r.row, r.reason, r.amount])).toEqual([
      [10, "unreadable", null],
      [57, "unreadable", null],
      [101, "unreadable", null],
    ]);
  });

  it("IMP-14@poc FR 1: a row the person excluded that could be written (a total, a duplicate) is not an error", () => {
    const rows = errorRowsOf([event(1), event(2)], plan([1, 2]), review, none, []);
    expect(rows).toEqual([]);
  });

  it("IMP-14@poc FR 1: an unreadable date is its own reason; the values go as the parse holds them", () => {
    const [row] = errorRowsOf([event(4, { date: null, balance: "12.00" })], plan([]), review, none, []);
    expect(row).toMatchObject({
      row: 4,
      reason: "date-unreadable",
      amount: "-1.50",
      currency: "EUR",
      balance: "12.00",
    });
  });

  it("IMP-14@poc FR 1: a row the bank marked «Невдала» is no error row (counted apart, IMP-01 FR 16)", () => {
    expect(errorRowsOf([event(1, { legs: [], bankStatus: "failed" })], plan([]), review, none, [])).toEqual(
      [],
    );
  });

  it("IMP-14@poc FR 1: a row with no currency of its own that went to an account the import made is no error row", () => {
    const bare = event(1, { currency: null, legs: [{ amount: "-1.50", currency: null }] as never });
    const alone = { accountId: null, accountCurrency: null, checks: {} } as never;
    const made = { ...plan([]), ownAccountId: "new" };
    expect(errorRowsOf([bare], made, alone, new Map([["new", "UAH"]]), [])).toEqual([]);
    // With no currency to lend the row stays an error: the rule itself is not weakened.
    expect(errorRowsOf([bare], made, alone, none, []).map((r) => r.reason)).toEqual(["currency"]);
  });

  it("IMP-14@poc FR 1: of two accounts of one file each row is judged with its own account's currency, a skipped account's rows are no errors", () => {
    const bare = (row: number, account: string) =>
      event(row, { account, currency: null, legs: [{ amount: "-1.50", currency: null }] as never });
    const alone = { accountId: null, accountCurrency: null, checks: {} } as never;
    const two = {
      ...plan([]),
      accounts: [
        { key: "x", accountId: "new" },
        { key: "y", accountId: null },
      ],
    } as FilePlan;
    const broken = event(3, { account: "x", legs: [], flags: ["amount-unreadable"] });
    const rows = errorRowsOf([bare(1, "x"), bare(2, "y"), broken], two, alone, new Map([["new", "UAH"]]), []);
    expect(rows.map((r) => r.row)).toEqual([3]);
  });
});
