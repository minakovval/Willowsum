// Printed signs, sides and marks are never turned by balances printed without a sign.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search, signed } from "./fixtures.test-helper.ts";

const size = (cents: number): string => money(Math.abs(cents));
const exact = (cents: number): string => (cents / 100).toFixed(2);
const INCOME = AMOUNTS.map(Math.abs);
const SPENT = INCOME.map((cents) => -cents);

/** «date; text; …own cells» of an account that starts at `start`. */
function file(
  start: number,
  amounts: readonly number[],
  names: readonly string[],
  own: (cents: number, balance: number) => readonly string[],
): string[][] {
  let balance = start;
  const rows = amounts.map((cents, i) => {
    balance += cents;
    return [day(i), `Shop ${i}`, ...own(cents, balance)];
  });
  return [["Date", "Text", ...names], ...rows];
}

const plus = (cents: number): string => (cents > 0 ? "+" : "") + size(cents);

describe("ENG-07@engine, FR 5: an overdrawn account whose balances are sizes", () => {
  it.each<[string, readonly number[], string, (cents: number) => string]>([
    ["a printed plus, only income", INCOME, "Amount", plus],
    ["a printed plus beside bare expenses", AMOUNTS, "Amount", plus],
    ["one column named as money in", INCOME, "Paid in", size],
    ["one column named as money out", SPENT, "Debit", size],
  ])("ENG-07@engine, FR 5: %s is not turned, the person is asked", (_, amounts, name, amount) => {
    const result = search(
      file(-9_000_000, amounts, [name, "Balance"], (cents, left) => [amount(cents), size(left)]),
    );
    expect(openFields(result)).toContain("direction");
    expect(signed(result).every((value) => value === null)).toBe(true);
  });

  it.each<[string, readonly number[], string, (cents: number) => string]>([
    ["a printed plus", INCOME, "Amount", plus],
    ["one column named as money in", INCOME, "Paid in", size],
    ["one column named as money out", SPENT, "Debit", size],
  ])("ENG-07@engine, FR 5: %s keeps its proof where the balance agrees", (_, amounts, name, amount) => {
    const result = search(
      file(9_000_000, amounts, [name, "Balance"], (cents, left) => [amount(cents), size(left)]),
    );
    expect(signed(result).slice(1)).toEqual(amounts.slice(1).map(exact));
  });
});

describe("ENG-06@engine, FR 3: marks that repeat the printed signs of the balances", () => {
  // Overdrawn before the first operation and after it, then only income: «DR» of the first balance, «CR» of the others.
  const start = -20_000;
  const mark = (left: number): string => (left < 0 ? "DR" : "CR");
  const income = [5_000, ...INCOME.map((cents) => cents + 20_000)];

  it("ENG-06@engine, FR 3: they never turn an amount printed in the column «Credit»", () => {
    const result = search(
      file(start, income, ["Debit", "Credit", "Balance", "Dr/Cr"], (cents, left) => [
        "",
        size(cents),
        money(left),
        mark(left),
      ]),
    );
    const wrong = signed(result).filter((value, i) => value !== null && value !== exact(income[i]!));
    expect(wrong).toEqual([]);
  });

  it.each<[string, (left: number) => string]>([
    ["on every row", mark],
    ["on the overdrawn rows only", (left) => (left < 0 ? "DR" : "")],
    ["on the other rows only", (left) => (left < 0 ? "" : "CR")],
  ])("ENG-06@engine, FR 3: they never sign the first, unchecked amount (%s)", (_, marks) => {
    const result = search(
      file(start, income, ["Amount", "Balance", "Dr/Cr"], (cents, left) => [
        size(cents),
        money(left),
        marks(left),
      ]),
    );
    expect(openFields(result)).toContain("direction");
    expect(signed(result)).toEqual([null, ...income.slice(1).map(exact)]);
  });
});

describe("ENG-06@engine, FR 3: short marks beside a balance printed as a size", () => {
  const names = ["Amount", "Balance", "Mark"];

  it.each(["DR.", "OD", "O/D", "D"])(
    "ENG-06@engine, FR 3: with «%s» unsigned amounts are asked, signed ones are read",
    (mark) => {
      const asked = search(
        file(-9_000_000, AMOUNTS, names, (cents, left) => [size(cents), size(left), mark]),
      );
      expect(openFields(asked)).toContain("direction");
      expect(signed(asked).every((value) => value === null)).toBe(true);
      const read = search(
        file(-9_000_000, AMOUNTS, names, (cents, left) => [money(cents), size(left), mark]),
      );
      expect(openFields(read)).not.toContain("direction");
      expect(signed(read)).toEqual(AMOUNTS.map(exact));
    },
  );

  it("ENG-06@engine, FR 3: «C» and «D» of the amounts leave the balance as it is", () => {
    const rows = file(9_000_000, AMOUNTS, ["Amount", "Mark", "Balance"], (cents, left) => [
      size(cents),
      cents < 0 ? "D" : "C",
      size(left),
    ]);
    expect(signed(search(rows)).slice(1)).toEqual(AMOUNTS.slice(1).map(exact));
  });

  it("ENG-06@engine, FR 3: «D» beside spending only is not taken for the sign of the balance", () => {
    const rows = file(9_000_000, SPENT, names, (cents, left) => [size(cents), size(left), "D"]);
    const wrong = signed(search(rows)).filter((value, i) => value !== null && value !== exact(SPENT[i]!));
    expect(wrong).toEqual([]);
  });
});

describe("ENG-07@engine, FR 5: wallets beside an unnamed money without two decimals", () => {
  it.each<[string, (cents: number) => string]>([
    ["one decimal, as a book gives it", (cents) => `${Math.trunc((cents * 3) / 100)},5`],
    ["three decimals", (cents) => `${money(cents * 3)}5`],
  ])("ENG-07@engine, FR 5: %s leaves the currency open", (_, value) => {
    const balances = [100_000, 900_000];
    const rows = AMOUNTS.map((cents, i) => {
      balances[i % 2]! += cents;
      const code = i % 2 ? "USD" : "EUR";
      return [day(i), `Shop ${i}`, money(cents), code, money(balances[i % 2]!), value(cents)];
    });
    const result = search([["Date", "Text", "Amount", "Currency", "Balance", "Value"], ...rows]);
    expect(openFields(result)).toEqual(["currency"]);
    expect(result.money!.currency).toMatchObject({ value: null, basis: "open" });
  });
});

describe("ENG-07@engine, FR 5: what must keep its proof", () => {
  it("ENG-06@engine, FR 3: a currency column may stand between the balance and its mark", () => {
    const names = ["Amount", "Balance", "Currency", "Dr/Cr"];
    const rows = file(-9_000_000, AMOUNTS, names, (cents, left) => [money(cents), size(left), "EUR", "DR"]);
    const result = search(rows);
    expect(openFields(result)).not.toContain("direction");
    expect(signed(result)).toEqual(AMOUNTS.map(exact));
  });

  it("ENG-07@engine, FR 5: the debt of a card turns the printed signs of purchases", () => {
    const rows = file(9_000_000, AMOUNTS, ["Amount", "Balance"], (cents, left) => [money(cents), size(left)]);
    const result = search(rows, { balanceMeans: "debt" });
    expect(result.direction!.rule).toMatchObject({ value: "reversed", basis: "proof" });
    expect(signed(result)).toEqual(AMOUNTS.map((cents) => exact(-cents)));
  });

  it("ENG-07@engine, FR 5: balances that print their minus turn signs printed the other way round", () => {
    const rows = file(-9_000_000, AMOUNTS, ["Amount", "Balance"], (cents, left) => [
      money(-cents),
      money(left),
    ]);
    const result = search(rows);
    expect(result.direction!.rule).toMatchObject({ value: "reversed", basis: "proof" });
    expect(signed(result)).toEqual(AMOUNTS.map(exact));
  });

  it("ENG-07@engine, FR 5: marks of spending beside money left do not question the printed signs", () => {
    const rows = file(9_000_000, SPENT, ["Amount", "Balance", "Dr/Cr"], (cents, left) => [
      money(cents),
      size(left),
      "DR",
    ]);
    const result = search(rows);
    expect(openFields(result)).not.toContain("direction");
    expect(signed(result)).toEqual(SPENT.map(exact));
  });

  it("ENG-07@engine, FR 5: a plus printed in both columns of a pair keeps the proof", () => {
    const rows = file(9_000_000, AMOUNTS, ["Debit", "Credit", "Balance"], (cents, left) => [
      cents < 0 ? `+${size(cents)}` : "",
      cents < 0 ? "" : `+${size(cents)}`,
      size(left),
    ]);
    const result = search(rows);
    expect(openFields(result)).toEqual([]);
    expect(signed(result)).toEqual(AMOUNTS.map(exact));
  });

  it("ENG-06@engine, FR 3: marks of income beside balances without a minus sign the first amount too", () => {
    const rows = file(9_000_000, INCOME, ["Amount", "Balance", "Dr/Cr"], (cents, left) => [
      size(cents),
      size(left),
      "CR",
    ]);
    const result = search(rows);
    expect(openFields(result)).toEqual([]);
    expect(signed(result)).toEqual(INCOME.map(exact));
  });
});
