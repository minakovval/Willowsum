// The currency of the joint search: what changed the account and what was only the purchase (ENG-06 FR 9; IMP-06 FR 3).
// Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, input, lines, money, statement } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type SearchResult, type TableAnswers } from "./search.ts";
import { readingsToShow } from "./variants.ts";

type Answers = Omit<TableAnswers, "table">;
type Cells = string[][];

const read = (cells: Cells, more: Partial<SearchInput> = {}, answers?: Answers): SearchResult => {
  const own = input(cells, more);
  return searchTable(answers ? { ...own, answers: { table: own.table.firstRecord, ...answers } } : own);
};

const EUR = { chosenCurrency: "EUR" };
const one = (code: string) => ({ kind: "one" as const, code });
const byRow = (rest: string | null) => ({ kind: "by-row" as const, rest });
const roles = (amount: number, balance: number | null = null) => ({ amount, balance });
const typed = (record: number, value: string) => ({ record, value: new Decimal(value) });

const shown = (result: SearchResult) =>
  result.reading!.operations.map((o) => [
    o.amount?.toFixed(2) ?? null,
    o.currency,
    o.original ? `${o.original.amount.toFixed(2)} ${o.original.currency}` : null,
  ]);
const without = (result: SearchResult) =>
  result.report.filter((row) => row.reason === "no-account-amount").map((row) => row.record);
const asked = (result: SearchResult) => {
  const field = result.open.find((open) => open.field === "currency");
  return field?.field === "currency" ? field.variants : null;
};
/** A column with one sign only is asked which way it goes. */
const MARKED = { direction: [{ field: "table" as const, value: "as-marked" as const }] };
const refused = (run: () => unknown) =>
  expect(run).toThrow(expect.objectContaining({ code: "ANSWER_INVALID" }));

const CASE1 = lines("Дата; Опис; Сума; Валюта; Сума в EUR", "13.01.2026; Alpenshop; -20,00; CHF; -18,40");

/** 20 rows whose balance moves by «Сума в EUR» only. */
function chained(): Cells {
  let balance = 100_000;
  const rows = Array.from({ length: 20 }, (_, i) => {
    const debited = -(310 + i * 137);
    const foreign = i % 3 === 0;
    balance += debited;
    const sum = money(foreign ? Math.round(debited * 1.1) : debited);
    return [day(i), "Shop", sum, foreign ? "CHF" : "EUR", money(debited), money(balance)];
  });
  return [["Дата", "Опис", "Сума", "Валюта", "Сума в EUR", "Залишок"], ...rows];
}

const HEADER_EUR = lines(
  "Date; Description; Amount; Currency",
  "13.01.2026; a; -12,00; EUR",
  "14.01.2026; b; -20,00; CHF",
  "15.01.2026; c; -7,00; EUR",
);

/** «Billing amount» stays empty in the first `empty` rows of 20. */
function card(empty: number): Cells {
  const rows = Array.from({ length: 20 }, (_, i) => [
    day(i),
    "Shop",
    money(-2000 - i),
    "CHF",
    i < empty ? "" : money(-1840 - i),
  ]);
  return [["Date", "Description", "Original amount", "Original currency", "Billing amount"], ...rows];
}

const AC4 = lines(
  "Дата; Опис; Сума операції; Валюта операції; Сума в валюті картки; SUM in EUR",
  "13.01.2026; a; -12,00; GBP; -14,10; -14,10",
  "14.01.2026; b; -20,00; CHF; -21,30; -21,30",
  "15.01.2026; c; -5,00; EUR; -5,00; -7,00",
);

describe("two amount columns and currency", () => {
  it("ENG-06@engine edge case 1: two readings of the row as printed, none chosen", () => {
    const card = readingsToShow(input(CASE1, EUR));
    if (card.kind !== "rows") throw new Error(card.kind);
    expect(card.result.amount).toBeNull();
    expect(card.result.money).toBeNull();
    const printed = card.variants
      .filter((v) => v.reads[0]!.amount!.isNegative())
      .map((v) => {
        const row = v.reads[0]!;
        const bought = row.original ? `${row.original.amount.toFixed(2)} ${row.original.currency}` : null;
        return [row.amount!.toFixed(2), row.currency, bought];
      });
    expect(printed).toHaveLength(2);
    expect(printed).toContainEqual(["-18.40", "EUR", "20.00 CHF"]);
    expect(printed).toContainEqual(["-20.00", "CHF", null]);
    expect(asked(read(CASE1, EUR, { roles: roles(2) }))).toEqual([byRow("EUR")]);
    expect(asked(read(CASE1, EUR, { roles: roles(4) }))).toEqual([one("EUR")]);
  });

  it("ENG-06@engine edge case 2: the chain holds with «Сума в EUR» only: proven, «Сума» kept as the original", () => {
    const result = read(chained(), EUR);
    expect(result.amount).toBe(4);
    expect(result.money!.currency).toMatchObject({ value: "EUR", basis: "proof" });
    expect(result.open.map((field) => field.field)).not.toContain("amount");
    expect(asked(result)).toBeNull();
    expect(shown(result).slice(0, 2)).toEqual([
      // No balance stands above the first row, so its direction stays a question of its own.
      [null, "EUR", "3.41 CHF"],
      ["-4.47", "EUR", null],
    ]);
    expect(result.reading!.operations.every((o) => o.marks.length === 0)).toBe(true);
    refused(() => read(chained(), EUR, { currency: one("CHF") }));
    refused(() => read(chained(), EUR, { currency: byRow(null) }));
    expect(read(chained(), EUR, { currency: one("EUR") }).money!.currency.basis).toBe("proof");
  });

  it("ENG-06@engine edge case 7: no codes: both columns are variants and -20,00 is never silently EUR", () => {
    const cells = lines("Дата; Опис; Сума; Сума в EUR", "13.01.2026; a; -20,00; -18,40");
    const card = readingsToShow(input(cells, EUR));
    if (card.kind !== "rows") throw new Error(card.kind);
    expect(card.result.open.map((field) => field.field)).toContain("amount");
    expect(new Set(card.variants.map((v) => v.answers.roles!.amount))).toEqual(new Set([2, 3]));
    for (const variant of card.variants) {
      const row = variant.reads[0]!;
      expect(row.amount!.abs().equals("20") && row.currency === "EUR").toBe(false);
    }
    const sum = read(cells, EUR, { roles: roles(2) });
    expect(sum.money!.currency).toMatchObject({ value: null, basis: "open" });
    expect(sum.money!.prefill).toBe("EUR");
    expect(sum.reading!.operations[0]!.currency).toBeNull();
  });

  it("ENG-06@engine edge case 13: EUR header, one CHF row: two variants; «no EUR sum» keeps the row out", () => {
    const more = { lines: ["Account EUR"] };
    const open = read(HEADER_EUR, more, { roles: roles(2) });
    expect(asked(open)).toEqual([byRow("EUR"), one("EUR")]);
    const settled = read(HEADER_EUR, more, { roles: roles(2), currency: one("EUR"), ...MARKED });
    expect(shown(settled).map((row) => row.slice(0, 2))).toEqual([
      ["-12.00", "EUR"],
      ["-7.00", "EUR"],
    ]);
    expect(without(settled)).toEqual([2]);
    expect(settled.money!.typable).toEqual([2]);
    expect(settled.money!.review).toBe(true);
    const done = read(HEADER_EUR, more, {
      ...MARKED,
      roles: roles(2),
      currency: one("EUR"),
      debited: [typed(2, "-18.40")],
    });
    expect(shown(done)[1]).toEqual(["-18.40", "EUR", "20.00 CHF"]);
    expect(without(done)).toEqual([]);
    expect(done.reading!.chronological).toEqual([1, 2, 3]);
  });

  it.each([5, 19])("ENG-06@engine FR 9: «Billing amount» empty in %i of 20 rows (#2505)", (empty) => {
    const cells = card(empty);
    const result = read(cells, EUR, { roles: roles(4), currency: one("EUR"), ...MARKED });
    expect(result.reading!.operations).toHaveLength(20 - empty);
    expect(without(result)).toHaveLength(empty);
    for (const operation of result.reading!.operations) {
      expect(operation.currency).toBe("EUR");
      expect(operation.original!.currency).toBe("CHF");
      expect(operation.amount!.abs().lt("20")).toBe(true);
    }
    expect(asked(read(cells, EUR, { roles: roles(4) }))).toEqual([one("EUR")]);
    expect(asked(read(cells, EUR, { roles: roles(2) }))).toEqual([byRow("EUR")]);
    const filled = read(cells, EUR, {
      ...MARKED,
      roles: roles(4),
      currency: one("EUR"),
      debited: [typed(1, "-18.00")],
    });
    expect(shown(filled)[0]).toEqual(["-18.00", "EUR", "20.00 CHF"]);
    expect(without(filled)).toHaveLength(empty - 1);
  });

  it("IMP-06@engine AC 4: the card's currency column is the sum, the purchase beside, «SUM in EUR» checks", () => {
    const result = read(AC4, EUR, { roles: roles(4), currency: one("EUR"), ...MARKED });
    expect(shown(result)).toEqual([
      ["-14.10", "EUR", "12.00 GBP"],
      ["-21.30", "EUR", "20.00 CHF"],
      ["-5.00", "EUR", null],
    ]);
    expect(result.reading!.operations.map((o) => o.marks)).toEqual([[], [], ["rate-mismatch"]]);
    expect(asked(read(AC4, EUR, { roles: roles(4) }))).toEqual([one("EUR")]);
    expect(asked(read(AC4, EUR, { roles: roles(2) }))).toEqual([byRow("EUR")]);
  });

  it("IMP-06@engine AC 5: 12,00 GBP on an EUR account is no operation until the debited amount is typed", () => {
    const cells = lines(
      "Date; Description; Amount; Currency",
      "13.01.2026; a; -8,00; EUR",
      "14.01.2026; b; -12,00; GBP",
    );
    const result = read(cells, EUR, { roles: roles(2), currency: one("EUR") });
    expect(result.reading!.operations.map((o) => o.record)).toEqual([1]);
    expect(without(result)).toEqual([2]);
    const answers = { ...MARKED, roles: roles(2), currency: one("EUR"), debited: [typed(2, "-14.10")] };
    const done = read(cells, EUR, answers);
    expect(shown(done)[1]).toEqual(["-14.10", "EUR", "12.00 GBP"]);
  });

  it("ENG-06@engine FR 9: a debit and credit pair carries the codes of its rows", () => {
    const cells = lines(
      "Date; Text; Debit; Credit; Currency",
      "13.01.2026; a; 12,00; ; CHF",
      "14.01.2026; b; ; 30,00; EUR",
    );
    const answers = {
      roles: { amount: { out: 2, in: 3 }, balance: null },
      currency: byRow(null),
      direction: [{ field: "table" as const, value: "as-marked" as const }],
    };
    expect(shown(read(cells, EUR, answers)).map((row) => row[1])).toEqual(["CHF", "EUR"]);
  });

  it("ENG-06@engine FR 9: all rows CHF on an EUR account are asked, and «no EUR sum» leaves no operation", () => {
    const cells = lines(
      "Date; Text; Amount; Currency",
      "13.01.2026; a; -8,00; CHF",
      "14.01.2026; b; -9,00; CHF",
    );
    const open = read(cells, EUR, { roles: roles(2) });
    expect(asked(open)).toEqual([byRow("EUR"), one("EUR")]);
    expect(open.money!.contradiction).not.toBeNull();
    const none = read(cells, EUR, { roles: roles(2), currency: one("EUR") });
    expect(none.reading!.operations).toEqual([]);
    expect(without(none)).toEqual([1, 2]);
    const several = read(cells, EUR, { roles: roles(2), currency: byRow("EUR") });
    expect(shown(several).map((row) => row[1])).toEqual(["CHF", "CHF"]);
  });

  it("ENG-06@engine FR 9: a row without a code takes the rest, or is asked", () => {
    const cells = lines(
      "Date; Text; Amount; Currency",
      "13.01.2026; a; -8,00; CHF",
      "14.01.2026; b; -9,00; ",
      "15.01.2026; c; -1,00; EUR",
    );
    const open = read(cells, {}, { roles: roles(2), currency: byRow(null) });
    expect(open.open).toContainEqual({ field: "row-currency", records: [2] });
    expect(shown(open).map((row) => row[1])).toEqual(["CHF", null, "EUR"]);
    const rest = read(cells, {}, { roles: roles(2), currency: byRow("USD") });
    expect(shown(rest).map((row) => row[1])).toEqual(["CHF", "USD", "EUR"]);
    expect(rest.open.map((field) => field.field)).not.toContain("row-currency");
  });

  it("ENG-06@engine FR 9: answers that cannot apply are refused", () => {
    const answers = { roles: roles(2), currency: one("EUR") };
    const more = { lines: ["Account EUR"] };
    for (const debited of [
      [typed(1, "-1")],
      [typed(2, "0")],
      [typed(2, "NaN")],
      [typed(2, "-1"), typed(2, "-1")],
      [typed(99, "-1")],
    ]) {
      refused(() => read(HEADER_EUR, more, { ...answers, debited }));
    }
    refused(() => read(HEADER_EUR, more, { ...answers, currency: one("ZZZ") }));
    refused(() => read(HEADER_EUR, more, { ...answers, currency: byRow("ZZZ") }));
    const plain = lines("Date; Text; Amount", "13.01.2026; a; -8,00", "14.01.2026; b; -9,00");
    refused(() => read(plain, {}, { roles: roles(2), currency: byRow("EUR") }));
  });

  it("ENG-06@engine FR 9: a file without codes asks no currency field and leaves the currency open", () => {
    const plain = lines("Date; Text; Amount", "13.01.2026; a; -8,00", "14.01.2026; b; -9,00");
    const result = read(plain, EUR, { roles: roles(2) });
    expect(asked(result)).toBeNull();
    expect(result.money!.currency).toMatchObject({ value: null, basis: "open" });
    expect(result.money!.prefill).toBe("EUR");
    expect(result.money!.review).toBe(false);
  });

  it("ENG-06@engine FR 9: a fee column is no purchase and does not let a CHF number into an EUR account", () => {
    const cells = lines("Date; Text; Amount; Currency; Fee amount", "13.01.2026; a; -20,00; CHF; -0,50");
    const result = read(cells, EUR, { roles: roles(2), currency: one("EUR") });
    expect(result.reading!.operations).toEqual([]);
    expect(without(result)).toEqual([1]);
  });

  const BILLING = "Date; Text; Original amount; Original currency; Billing amount; Billing currency";

  it("ENG-06@engine FR 9: the currency of the account says nothing of a column of purchases", () => {
    const cells = lines(
      BILLING,
      "13.01.2026; a; -94,39; CHF; -94,39; CHF",
      "14.01.2026; b; -23,39; EUR; -22,08; CHF",
    );
    const answers = { ...MARKED, roles: roles(2), currency: one("CHF") };
    const result = read(cells, { lines: ["Account CHF"] }, answers);
    expect(shown(result)).toEqual([["-94.39", "CHF", null]]);
    expect(without(result)).toEqual([2]);
  });

  it("ENG-06@engine FR 9: without codes another column of the account keeps a differing figure out", () => {
    const cells = lines(
      "Date; Text; Amount; Currency; Amount in EUR",
      "13.01.2026; a; -34,71; ; -36,80",
      "14.01.2026; b; -16,00; ; -16,00",
    );
    const result = read(cells, { ...EUR, lines: ["Account EUR"] }, { ...MARKED, roles: roles(2) });
    expect(shown(result)).toEqual([["-16.00", "EUR", null]]);
    expect(without(result)).toEqual([1]);
  });

  it("ENG-06@engine FR 9: a purchase the card column leaves empty is not taken for the account's", () => {
    const cells = lines(
      "Date; Text; Original amount; Original currency; Billing amount",
      "13.01.2026; a; -35,61; ; ",
      "14.01.2026; b; -16,00; ; -16,00",
    );
    const result = read(cells, { ...EUR, lines: ["Account EUR"] }, { ...MARKED, roles: roles(2) });
    expect(without(result)).toEqual([1]);
  });

  it("ENG-06@engine FR 9: the row no balance verifies is not taken against another column", () => {
    const rows = statement(AMOUNTS.slice(0, 8)).map(([date, text, amount, balance], i) =>
      i === 0
        ? [date!, text!, "-121,50", "CHF", amount!, balance!]
        : [date!, text!, amount!, "EUR", amount!, balance!],
    );
    const cells = [["Date", "Text", "Amount", "Currency", "Amount in EUR", "Balance"], ...rows];
    const result = read(cells, EUR, { roles: roles(2, 5) });
    expect(result.money!.currency).toMatchObject({ value: "EUR", basis: "proof" });
    expect(without(result)).toEqual([1]);
    expect(result.reading!.operations.map((o) => o.record)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });
});
