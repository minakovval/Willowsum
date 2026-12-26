// A currency column whose header is in no list of words, with names in its cells (ENG-06 FR 9; ENG-05 FR 3). Synthetic.
import { describe, expect, it } from "vitest";

import { isCurrencyText } from "../currency/mention.ts";
import { input, lines } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput } from "./search.ts";

const read = (cells: string[][], more: Partial<SearchInput>, answers: object = {}) => {
  const own = input(cells, more);
  const roles = { amount: 2, balance: null };
  const direction = [{ field: "table" as const, value: "as-marked" as const }];
  return searchTable({ ...own, answers: { table: own.table.firstRecord, roles, direction, ...answers } });
};

describe("a currency column nobody names", () => {
  it.each([
    ["Moneda", "franco suizo"],
    ["Mena", "Swiss franc"],
    ["Ccy", "US dollar"],
    ["Curr.", "CHF (Swiss franc)"],
  ])("ENG-06@engine edge case 13: «%s» of «%s» is not silently the EUR account's", (header, name) => {
    for (const others of ["", "euro"]) {
      const cells = lines(
        `Date; Text; Amount; ${header}`,
        `13.01.2026; a; -12,00; ${others}`,
        `14.01.2026; b; -20,00; ${name}`,
        `15.01.2026; c; -9,00; ${others}`,
      );
      const more = { lines: ["Account EUR"], chosenCurrency: "EUR" };
      const open = read(cells, more);
      expect(open.open.map((field) => field.field)).toContain("currency");
      expect(open.money!.review).toBe(true);
      const told = read(cells, more, { currency: { kind: "one", code: "EUR" } });
      expect(told.reading!.operations.map((o) => o.record)).toEqual([1, 3]);
      expect(told.money!.typable).toEqual([2]);
    }
  });

  it("ENG-06@engine FR 9: a description that mentions a currency is no currency column", () => {
    const cells = lines(
      "Date; Text; Amount; Memo",
      "13.01.2026; a; -12,00; Swiss franc exchange",
      "14.01.2026; b; -20,00; Euro Shop",
      "15.01.2026; c; -9,00; Dollar Store 12",
    );
    const result = read(cells, { lines: ["Account EUR"] });
    expect(result.money!.currency).toMatchObject({ value: "EUR", basis: "proof" });
    expect(result.open).toEqual([]);
    expect(result.money!.review).toBe(false);
  });

  it.each([
    ["US-Dollar", true],
    ["CHF / EUR", true],
    ["Euro Shop", false],
    ["CHF 20", false],
    ["-", false],
    ["euro ".repeat(20), false],
  ])("ENG-05@engine FR 3: «%s» is only a currency: %s", (text, only) => {
    expect(isCurrencyText(text)).toBe(only);
  });
});
