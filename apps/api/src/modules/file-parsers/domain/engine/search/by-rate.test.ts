// A sum of the account the caller calculates at a rate (ENG-06 FR 9, edge case 13; ENG-07 FR 9). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { input, lines } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type SearchResult, type TableAnswers } from "./search.ts";

const read = (cells: string[][], more: Partial<SearchInput>, answers: Omit<TableAnswers, "table">) => {
  const own = input(cells, more);
  return searchTable({ ...own, answers: { table: own.table.firstRecord, ...answers } });
};
const EUR = { chosenCurrency: "EUR", lines: ["Account EUR"] };
const base = (amount: number) => ({
  roles: { amount, balance: null },
  currency: { kind: "one" as const, code: "EUR" },
  direction: [{ field: "table" as const, value: "as-marked" as const }],
});
const typed = (record: number, value: string, rateDate?: string) => ({
  record,
  value: new Decimal(value),
  ...(rateDate !== undefined && { rateDate }),
});
const byRate = (result: SearchResult) =>
  result.money!.byRate.map((row) => [row.record, row.amount.toFixed(2), row.currency]);

const SINGLE = lines(
  "Date; Description; Amount; Currency",
  "13.01.2026; a; -12,00; EUR",
  "14.01.2026; b; -20,00; CHF",
  "15.01.2026; c; -7,00; EUR",
);
const CARD = lines(
  "Date; Description; Original amount; Original currency; Billing amount",
  "13.01.2026; a; -12,00; EUR; -12,00",
  "14.01.2026; b; -20,00; CHF; ",
);

describe("a sum of the account by a rate", () => {
  it("ENG-06@engine, edge case 13: the CHF row is offered for conversion and then needs no review", () => {
    const open = read(SINGLE, EUR, base(2));
    expect(byRate(open)).toEqual([[2, "-20.00", "CHF"]]);
    expect(open.money!.review).toBe(true);
    const done = read(SINGLE, EUR, { ...base(2), debited: [typed(2, "-21.37", "2026-01-14")] });
    const row = done.reading!.operations[1]!;
    expect([row.amount!.toFixed(2), row.currency, row.rateDate]).toEqual(["-21.37", "EUR", "2026-01-14"]);
    expect([row.original!.amount.toFixed(2), row.original!.currency, row.marks]).toEqual([
      "20.00",
      "CHF",
      [],
    ]);
    expect(done.money!.review).toBe(false);
    expect(done.money!.contradiction).toBeNull();
    expect(byRate(done)).toEqual(byRate(open));
  });

  it("ENG-07@engine FR 9: the rate date asks for no review, a typed sum has none", () => {
    const done = read(SINGLE, EUR, { ...base(2), debited: [typed(2, "-21.37")] });
    expect(done.reading!.operations[1]).not.toHaveProperty("rateDate");
    expect(done.money!.review).toBe(false);
  });

  it("ENG-06@engine FR 9: an empty cell of the account's sum with another code is offered", () => {
    const open = read(CARD, EUR, base(4));
    expect(byRate(open)).toEqual([[2, "-20.00", "CHF"]]);
    const done = read(CARD, EUR, { ...base(4), debited: [typed(2, "-21.37", "2026-01-14")] });
    expect(done.reading!.operations.map((o) => o.amount!.toFixed(2))).toEqual(["-12.00", "-21.37"]);
  });

  it("ENG-06@engine FR 9: when all rows are of another money the direction is asked before the sum", () => {
    const cells = lines(
      "Date; Text; Amount; Currency",
      "13.01.2026; a; -8,00; CHF",
      "14.01.2026; b; -9,00; CHF",
    );
    const { direction, ...answers } = base(2);
    const open = read(cells, EUR, answers);
    expect(open.open.map((field) => field.field)).toContain("direction");
    expect(byRate(open)).toEqual([]);
    expect(byRate(read(cells, EUR, { ...answers, direction }))).toEqual([
      [1, "-8.00", "CHF"],
      [2, "-9.00", "CHF"],
    ]);
  });

  it.each([
    ["no code on the row", "13.01.2026; a; -20,00; ; ", ""],
    ["the account's own code", "13.01.2026; a; -20,00; EUR; ", ""],
    ["a code nobody reads", "13.01.2026; a; -20,00; francs?; ", ""],
    ["a figure in another column", "13.01.2026; a; -20,00; CHF; ; -0,40", "; Cashback"],
  ])("ENG-06@engine FR 9: an empty sum with %s is left to a person", (_, row, header) => {
    const rest = header ? "; " : "";
    const cells = lines(
      `Date; Description; Original amount; Original currency; Billing amount${header}`,
      `12.01.2026; z; -12,00; EUR; -12,00${rest}`,
      row,
    );
    const result = read(cells, EUR, base(4));
    expect(byRate(result)).toEqual([]);
    expect(() => read(cells, EUR, { ...base(4), debited: [typed(2, "-1", "2026-01-13")] })).toThrow(
      expect.objectContaining({ code: "ANSWER_INVALID" }),
    );
  });

  it("ENG-06@engine FR 9: a sum in the account's money printed elsewhere is no case for a rate", () => {
    const cells = lines("Date; Text; Amount; Currency; Amount in EUR", "13.01.2026; a; -20,00; CHF; -18,40");
    const result = read(cells, EUR, base(2));
    expect(byRate(result)).toEqual([]);
    const done = read(cells, EUR, { ...base(2), debited: result.money!.typable.map((r) => typed(r, "-19")) });
    expect(done.money!.review).toBe(true);
  });

  it.each(["2026-02-30", "14.01.2026", ""])("ENG-06@engine FR 9: the rate date «%s» is refused", (date) => {
    expect(() => read(SINGLE, EUR, { ...base(2), debited: [typed(2, "-21.37", date)] })).toThrow(
      expect.objectContaining({ code: "ANSWER_INVALID" }),
    );
  });

  it("ENG-06@engine FR 9: a calculated sum of the other way than the purchase is refused", () => {
    expect(() => read(SINGLE, EUR, { ...base(2), debited: [typed(2, "21.37", "2026-01-14")] })).toThrow(
      expect.objectContaining({ code: "ANSWER_INVALID" }),
    );
  });

  it("ENG-06@engine FR 9: a calculated sum is no proof of a currency, a role or a balance", () => {
    const open = read(SINGLE, {}, { roles: { amount: 2, balance: null } });
    expect(open.money!.currency.value).toBeNull();
    expect(byRate(open)).toEqual([]);
    const before = read(SINGLE, EUR, base(2));
    const after = read(SINGLE, EUR, { ...base(2), debited: [typed(2, "-21.37", "2026-01-14")] });
    expect(after.money!.currency).toEqual(before.money!.currency);
    expect([after.amount, after.balance, after.chain]).toEqual([before.amount, before.balance, before.chain]);
  });

  it("ENG-06@engine FR 9: a doubt of another row still asks for review", () => {
    const cells = [...SINGLE, ["16.01.2026", "d", "-3,00", "francs?"]];
    const result = read(cells, EUR, { ...base(2), debited: [typed(2, "-21.37", "2026-01-14")] });
    expect(result.money!.review).toBe(true);
  });

  it("ENG-06@engine FR 9: the remaining rows may look alike in two columns: the sum is still taken", () => {
    const cells = lines(
      "Date; Text; Amount; Currency; Amount in EUR",
      "13.01.2026; a; -146,29; ; -146,29",
      "14.01.2026; b; -181,83; ; -181,83",
      "15.01.2026; c; 139,70; CHF; ",
    );
    const result = read(cells, EUR, { ...base(2), debited: [typed(3, "131.00", "2026-01-15")] });
    expect(result.money!.review).toBe(false);
  });
});
