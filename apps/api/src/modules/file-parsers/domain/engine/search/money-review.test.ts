// Forms of statements found by the review of the money of the search (ENG-06 FR 9; IMP-06 FR 3). Synthetic data only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, input, lines, statement } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type SearchResult, type TableAnswers } from "./search.ts";

const read = (
  cells: string[][],
  more: Partial<SearchInput>,
  answers?: Omit<TableAnswers, "table">,
): SearchResult => {
  const own = input(cells, more);
  return searchTable(answers ? { ...own, answers: { table: own.table.firstRecord, ...answers } } : own);
};
const amount = (column: number) => ({
  roles: { amount: column, balance: null },
  direction: [{ field: "table" as const, value: "as-marked" as const }],
});
const EUR = { kind: "one" as const, code: "EUR" };
const LINE = { lines: ["Account EUR"] };
const asked = (result: SearchResult) => result.open.some((field) => field.field === "currency");
const without = (result: SearchResult) =>
  result.report.filter((row) => row.reason === "no-account-amount").map((row) => row.record);

/** 20 rows whose chain holds, with a column of codes. */
const chained = (header: string, codeOf: (row: number) => string, unit = ""): string[][] => [
  ["Date", "Text", "Amount", header, "Balance"],
  ...statement(AMOUNTS).map((row, i) => [row[0]!, row[1]!, row[2]!, codeOf(i), `${row[3]!}${unit}`]),
];

describe("money of the search: forms of the review", () => {
  it.each([
    ["Currency", "chf"],
    ["Currency", "Swiss franc"],
    ["Currency", "zł"],
    ["Currency", "US$"],
    ["Cur", "chf"],
  ])(
    "ENG-06@engine FR 9: a column «%s» of «%s» is read as a currency under an EUR header",
    (header, code) => {
      const cells = lines(
        `Date; Text; Amount; ${header}`,
        `13.01.2026; a; -12,00; ${code}`,
        `14.01.2026; b; -20,00; ${code}`,
      );
      const open = read(cells, LINE, amount(2));
      expect(open.money!.currency.value).toBeNull();
      expect(asked(open)).toBe(true);
      const settled = read(cells, LINE, { ...amount(2), currency: EUR });
      expect(settled.reading!.operations).toEqual([]);
      expect(without(settled)).toEqual([1, 2]);
    },
  );

  it("IMP-06@engine FR 3: a few filled currency cells do not prove the currency of a chained account", () => {
    const result = read(
      chained("Currency", (i) => (i === 4 ? "CHF" : "")),
      {},
    );
    expect(result.chain).toBe("holds");
    expect(result.money!.currency.basis).toBe("open");
    expect(asked(result)).toBe(true);
  });

  it("IMP-06@engine FR 3: the currency of the purchases does not prove that of a chained account", () => {
    const result = read(
      chained("Original currency", () => "CHF"),
      {},
    );
    expect(result.money!.currency.basis).toBe("open");
    expect(asked(result)).toBe(true);
  });

  it("ENG-06@engine FR 9: codes of every row still prove the currency of a chained account", () => {
    const result = read(
      chained("Currency", () => "CHF"),
      {},
    );
    expect(result.money!.currency).toMatchObject({ value: "CHF", basis: "proof" });
  });

  it("ENG-06@engine FR 9: balances printed in CHF contradict an EUR header", () => {
    const result = read(
      chained("Note", () => "", " CHF"),
      LINE,
    );
    expect(result.money!.currency.value).toBeNull();
    expect(asked(result)).toBe(true);
  });

  it("ENG-06@engine FR 9: a sign in the name of the amount column contradicts an EUR header", () => {
    const cells = lines("Date; Text; Amount (£)", "13.01.2026; a; -20,00", "14.01.2026; b; -7,00");
    const result = read(cells, LINE, amount(2));
    expect(result.money!.currency.value).toBeNull();
    expect(asked(result)).toBe(true);
  });

  it.each(["Cashback amount", "Tax amount", "VAT total"])(
    "ENG-06@engine edge case 13: «%s» beside does not let the CHF number into the EUR account",
    (header) => {
      const cells = lines(
        `Date; Text; Amount; Currency; ${header}`,
        "13.01.2026; a; -12,00; EUR; 0,12",
        "14.01.2026; b; -20,00; CHF; 0,20",
      );
      const result = read(cells, LINE, { ...amount(2), currency: EUR });
      expect(result.reading!.operations.map((o) => o.record)).toEqual([1]);
      expect(without(result)).toEqual([2]);
    },
  );

  it("ENG-06@engine edge case 7: «Billing currency» does not name the currency of «Amount» beside it", () => {
    const cells = lines(
      "Date; Text; Amount; Billing amount; Billing currency",
      "13.01.2026; a; -20,00; -18,40; EUR",
      "14.01.2026; b; -7,00; -7,00; EUR",
    );
    expect(read(cells, {}, amount(2)).money!.currency.value).toBeNull();
    const settled = read(cells, {}, { ...amount(2), currency: EUR });
    expect(settled.reading!.operations.map((o) => o.record)).toEqual([2]);
    expect(without(settled)).toEqual([1]);
  });

  it("IMP-06@engine FR 3: a row without a figure in «Amount in EUR» is not taken from «Amount»", () => {
    const cells = lines(
      "Date; Text; Amount; Amount in EUR",
      "13.01.2026; a; -20,00; ",
      "14.01.2026; b; -7,00; -7,00",
      "15.01.2026; c; -8,00; -8,00",
    );
    const result = read(cells, LINE, amount(2));
    expect(without(result)).toEqual([1]);
    expect(result.money!.review).toBe(true);
  });
});
