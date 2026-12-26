// A currency column whose header is in no list of words, with names in its cells (ENG-06 FR 9; ENG-05 FR 3). Synthetic.
import { describe, expect, it } from "vitest";

import { isCurrencyText } from "../currency/mention.ts";
import { DICTIONARIES } from "../words/roles.ts";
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

// A set of local additions may have no word for a currency.
const HEADERS = Object.entries(DICTIONARIES).flatMap(([language, { headers }]): [string, string][] => {
  const word = (headers as { currency?: readonly string[] }).currency?.at(-1);
  return word ? [[language, word]] : [];
});
const EUR = { lines: ["Account EUR"], chosenCurrency: "EUR" };
const column = (header: string, values: readonly string[]) =>
  lines(
    `Date; Text; Amount; ${header}`,
    ...values.map((value, i) => `${13 + i}.01.2026; a${i}; -${12 + 3 * i},00; ${value}`),
  );

describe("a short form under a currency header of any language", () => {
  it.each([...HEADERS, ["no list", "Qa"]])(
    "ENG-06@engine edge case 13: %s «%s» with «Fr.» is not silently the EUR account's",
    (_language, header) => {
      for (const short of ["Fr.", "SFr."]) {
        const cells = column(header, [short, "€", short]);
        const open = read(cells, EUR);
        expect(open.open.map((field) => field.field)).toContain("currency");
        expect(open.money!.review).toBe(true);
        const told = read(cells, EUR, { currency: { kind: "one", code: "EUR" } });
        expect(told.money!.typable).toEqual([1, 3]);
      }
    },
  );

  it.each(HEADERS)("ENG-06@engine FR 9: %s «%s» of «€» asks nothing of the EUR account", (_, header) => {
    const result = read(column(header, ["€", "€", "€"]), EUR);
    expect(result.open).toEqual([]);
    expect(result.money!.review).toBe(false);
  });

  it.each([
    ["Day", ["Mo", "Di", "Fr"]],
    ["Memo", ["Fr. Müller", "Fr. Huber", "Fr 13.02"]],
    ["Size", ["20 ft", "40 ft", "20 ft"]],
  ])("ENG-06@engine FR 9: «%s» is no currency column", (header, values) => {
    const result = read(column(header, values), EUR);
    expect(result.open).toEqual([]);
    expect(result.money!.review).toBe(false);
  });

  it("ENG-05@engine FR 3: «Fr.» alone never proves CHF", () => {
    for (const header of ["Ccy", "Qa"]) {
      const result = read(column(header, ["Fr.", "Fr.", "Fr."]), {});
      expect(result.money!.currency.value).toBeNull();
    }
  });
});
