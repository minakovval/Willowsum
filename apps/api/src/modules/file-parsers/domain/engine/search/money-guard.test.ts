// The one guard of money (ENG-06 FR 9, edge case 13): `review` is false only where everything printed agrees with the
// currency taken. And the answers and rows the guard does not speak for. Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { AMOUNTS, input, lines, statement } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type TableAnswers } from "./search.ts";

const EUR = { kind: "one" as const, code: "EUR" };
const DIRECTION = [{ field: "table" as const, value: "as-marked" as const }];

const read = (cells: string[][], answers: object = {}, more: Partial<SearchInput> = {}) => {
  const own = input(cells, more);
  const table = own.table.firstRecord;
  const all = { table, direction: DIRECTION, currency: EUR, ...answers } as TableAnswers;
  return searchTable({ ...own, answers: all });
};
const roles = (amount: number, balance: number | null = null) => ({ roles: { amount, balance } });

/** Two rows of an EUR account; every part may print something of its own. */
function file({
  header = "Date; Text; Amount; Currency; Amount in EUR; Balance",
  first = "13.01.2026; a; -12,00; EUR; -12,00; 988,00",
  second = "14.01.2026; b; -20,00; EUR; -20,00; 968,00",
} = {}): string[][] {
  return lines(header, first, second);
}

describe("the guard of money", () => {
  it("ENG-06@engine edge case 13: a file that agrees with the currency needs no review", () => {
    const result = read(file(), roles(2, 5), { lines: ["Account EUR"] });
    expect(result.money!.currency.value).toBe("EUR");
    expect(result.money!.review).toBe(false);
  });

  it.each([
    ["the name of the amount column", { header: "Date; Text; Amount CHF; Currency; Amount in EUR; Balance" }],
    ["the name of another column", { header: "Date; Text; Amount; Currency; Fee CHF; Balance" }],
    ["the name of the balance column", { header: "Date; Text; Amount; Currency; Amount in EUR; Balance £" }],
    ["a text beside an amount", { second: "14.01.2026; b; -20,00 CHF; EUR; -20,00; 968,00" }],
    ["a text beside a balance", { second: "14.01.2026; b; -20,00; EUR; -20,00; 968,00 CHF" }],
    [
      "a text beside a fee",
      {
        header: "Date; Text; Amount; Currency; Fee; Balance",
        second: "14.01.2026; b; -20,00; EUR; 0,20 CHF; 968,00",
      },
    ],
    ["a currency cell", { second: "14.01.2026; b; -20,00; chf; -20,00; 968,00" }],
    [
      "a cell nobody reads in a column named a currency",
      { second: "14.01.2026; b; -20,00; XQZ; -20,00; 968,00" },
    ],
  ])("ENG-06@engine edge case 13: another currency in %s asks for a review", (_, parts) => {
    const result = read(file(parts), roles(2, 5), { lines: ["Account EUR"] });
    expect(result.money!.review).toBe(true);
  });

  it("ENG-06@engine edge case 13: another currency above the table asks for a review", () => {
    const result = read(file(), roles(2, 5), { lines: ["Account EUR", "Fees are charged in $"] });
    expect(result.money!.review).toBe(true);
  });

  it("ENG-06@engine FR 9: another code is taken while the currency is open", () => {
    const cells = lines("Date; Text; Amount", "13.01.2026; a; -12,00", "14.01.2026; b; -20,00");
    const answer = { ...roles(2), currency: { kind: "one", code: "CHF" } };
    const result = read(cells, answer, { chosenCurrency: "EUR" });
    expect(result.money!.currency).toMatchObject({ value: "CHF", basis: "person" });
    expect(result.money!.review).toBe(true);
  });

  it.each(["__proto__", "eur", "EURO", ""])(
    "ENG-06@engine FR 9: a chosen account «%s» is no code and chooses nothing",
    (chosenCurrency) => {
      const cells = lines("Date; Text; Amount", "13.01.2026; a; -12,00", "14.01.2026; b; -20,00");
      const result = read(cells, { ...roles(2), currency: undefined }, { chosenCurrency });
      expect(result.money!.prefill).toBeNull();
      expect(result.money!.contradiction).toBeNull();
      expect(result.money!.currency.basis === "open" && result.money!.currency.alive).not.toContain(
        chosenCurrency,
      );
    },
  );

  it.each(["1e9000000", "100000000000000000000", "0.1234567890123456789012345"])(
    "ENG-06@engine FR 9: a typed amount %s that cannot be stored is refused",
    (value) => {
      const cells = lines(
        "Date; Text; Amount; Currency",
        "13.01.2026; a; -12,00; EUR",
        "14.01.2026; b; -20,00; CHF",
      );
      const debited = [{ record: 2, value: new Decimal(value) }];
      expect(() => read(cells, { ...roles(2), debited })).toThrow(
        expect.objectContaining({ code: "ANSWER_INVALID" }),
      );
    },
  );

  it.each([
    ["Original amount; Original currency", "-20,00; CHF"],
    ["Purchase; Currency", "-20,00; CHF"],
  ])("ENG-06@engine edge case 13: a zero beside «%s» is no operation of 0,00", (header, bought) => {
    const cells = lines(
      `Date; Text; Billing amount; ${header}`,
      "13.01.2026; a; -12,00; -12,00; EUR",
      `14.01.2026; b; 0,00; ${bought}`,
    );
    const result = read(cells, roles(2));
    expect(result.reading!.operations.map((o) => o.record)).toEqual([1]);
    expect(result.money!.typable).toEqual([2]);
    expect(result.report).toContainEqual(expect.objectContaining({ record: 2, reason: "no-account-amount" }));
  });

  it("ENG-06@engine edge case 13: a row the balance cannot verify is not taken where an equal column differs", () => {
    const rows = statement(AMOUNTS).map(([date, text, debit, balance], i) => [
      date!,
      text!,
      i === 0 ? "-9,33" : debit!,
      i === 0 ? "CHF" : "EUR",
      debit!,
      balance!,
    ]);
    const cells = [["Date", "Text", "Amount", "Currency", "Debited", "Balance"], ...rows];
    const answers = { ...roles(2, 5), direction: [] };
    const result = read(cells, answers, { lines: ["Account EUR"] });
    expect(result.chain).toBe("holds");
    expect(result.money!.typable).toEqual([1]);
  });

  it("ENG-06@engine edge case 13: a copy of the column taken for the balance still speaks for the account", () => {
    const cells = lines(
      "Date; Text; Spent; Debit; SUM in USD",
      "13.01.2026; a; -115,36; -146,72; -146,72",
      "14.01.2026; b; -125,40; -31,36; -31,36",
      "15.01.2026; c; -52,43; -60,00; -60,00",
    );
    const answers = { ...roles(2, 3), currency: { kind: "one", code: "USD" }, direction: [] };
    const result = read(cells, answers, { lines: ["Account USD"] });
    expect(result.money!.typable).toEqual([1, 2, 3]);
  });
});
