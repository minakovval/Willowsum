// What the added words may not take from the search (ENG-06@engine FR 2, ENG-03@engine FR 6). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { decideOwed } from "../owed/decide.ts";
import { day, money, openFields, search, signed } from "./fixtures.test-helper.ts";

const CENTS = [5000, -1250, -300, 50_000, -4210, -99, -15_000, 2500, -760];
const TRUTH = CENTS.map((cents) => (cents / 100).toFixed(2));

/** Unsigned amounts with a balance; the cells of the two columns before the amount are given. */
function typed(headers: readonly [string, string], cells: (cents: number, i: number) => [string, string]) {
  let balance = 100_000;
  return [
    ["Data", "Descrição", ...headers, "Montante", "Saldo"],
    ...CENTS.map((cents, i) => {
      balance += cents;
      return [day(i), `Loja ${i}`, ...cells(cents, i), money(Math.abs(cents)), money(balance)];
    }),
  ];
}
const category = (cents: number) => (cents < 0 ? "Pagamentos" : "Recebimentos");

describe("added words beside the bank's own marks", () => {
  it("ENG-06@engine FR 2: a category of added words does not stand before the column of debit and credit", () => {
    // The first row is a payment that came back: only the bank's mark tells it, for no link checks the oldest row.
    const file = typed(["Categoria", "D/C"], (cents, i) => [
      i === 0 ? "Pagamentos" : category(cents),
      cents < 0 ? "DR" : "CR",
    ]);
    expect(signed(search(file))).toEqual(TRUTH);
  });

  it("ENG-03@engine FR 6: a category of added words does not hide a neutral mark", () => {
    const file = typed(["Categoria", "D/C"], (cents, i) => [
      category(cents),
      i === 3 ? "neutral" : cents < 0 ? "debit" : "credit",
    ]);
    const result = search(file);
    expect(openFields(result)).toContain("direction");
    expect(signed(result)[3]).toBeNull();
  });

  it("ENG-06@engine FR 2: of two columns of added words that disagree none says the side", () => {
    const file = typed(["Categoria", "Tipo"], (cents, i) => [
      i === 0 ? "Pagamentos" : category(cents),
      cents < 0 ? "saídas" : "entradas",
    ]);
    const result = search(file);
    expect(openFields(result)).toContain("direction");
    expect(signed(result)[0]).toBeNull();
  });

  it("ENG-06@engine FR 2: a sum of fees named so by a dictionary is not left out as row numbers", () => {
    let balance = 100_000;
    const rows = [0, -300, 50_000, -4210, -99, -15_000, 2500, -760].map((cents, i) => {
      balance += cents;
      return [day(i), `Shop ${i}`, money(cents), money(balance), String(i + 1)];
    });
    expect(search([["Дата", "Опис", "Сума", "Залишок", "Сума комісій"], ...rows]).amount).toBeNull();
  });

  it("ENG-06@engine FR 2: a sign that only the header dictionaries show is told", () => {
    // Every row fills the second column and raises the balance: money that leaves by the header.
    let balance = new Decimal("300");
    const rows = ["54.20", "12.00", "33.10", "7.45", "81.00", "19.99", "5.00"].map((text) => {
      const value = new Decimal(text);
      balance = balance.plus(value);
      return { cells: [null, { value, sign: null, word: null }], type: null, balance };
    });
    const signs = (headers: string[]) =>
      decideOwed({
        rows,
        headers,
        opening: null,
        closing: null,
        headerContradicts: false,
        dateColumns: [[rows.map((_, i) => `2026-03-0${i + 1}`)]],
        others: [],
        chosen: "money",
        lines: [],
        descriptions: rows.map(() => null),
      }).signs;
    expect(signs(["Qa", "Qb"])).toEqual([]);
    expect(signs(["Jóváírás", "Terhelés"])).toContain("expense-rows-come-in");
  });
});
