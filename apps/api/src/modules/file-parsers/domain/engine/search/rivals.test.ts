// Another reading of the money keeps the amount open (ENG-06 FR 3): a second currency beside a pair, a balance the
// amounts do not move, money where no link checks it. Synthetic data only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search, signed, statement } from "./fixtures.test-helper.ts";

const EUR = [-10, -20, 50, -35, -15, 30, -25, -40, 45, -12, -18, 20];
const read = (n: number) => `${n},00`;
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ".");

/** «date; text; debit HUF; credit HUF; balance HUF; amount EUR; balance EUR»; row `two` moves both HUF columns. */
function twoCurrencies(two: number | null, debit: (n: number, row: number) => string = read): string[][] {
  let eur = 1000;
  let huf = 400_000;
  return EUR.map((amount, i) => {
    const own = amount * 400 + Math.sign(amount) * (i + 1);
    eur += amount;
    huf += own;
    const one = own < 0 ? [debit(-own, i), ""] : ["", read(own)];
    const both = own < 0 ? [read(500 - own), read(500)] : [read(500), read(500 + own)];
    const sides = i === two ? both : one;
    return [day(i), "Shop", ...sides, read(huf), read(amount), read(eur)];
  });
}

/** Debits only, but for one refund printed beside a debit: the credit column has no row of its own. */
function oneCredit(): string[][] {
  let eur = 1000;
  let huf = 400_000;
  return EUR.map((amount, i) => {
    const own = Math.abs(amount) * 400 + i + 1;
    eur -= Math.abs(amount);
    huf -= i === 5 ? own - 500 : own;
    return [
      day(i),
      "Shop",
      read(own),
      i === 5 ? read(500) : "",
      read(huf),
      read(-Math.abs(amount)),
      read(eur),
    ];
  });
}

describe("two currencies and a row with both a debit and a credit", () => {
  const conflicting = (n: number, row: number) => (row === 1 ? `${n}.00` : row === 3 ? grouped(n) : read(n));
  it.each([
    ["no such row", twoCurrencies(null)],
    ["the oldest row", twoCurrencies(0)],
    ["the oldest row, newest first", twoCurrencies(0).reverse()],
    ["a row between two balances", twoCurrencies(5)],
    ["a row between two balances with the only credit", oneCredit()],
    ["the oldest row and an unread debit", twoCurrencies(0, conflicting)],
  ])("ENG-06@engine FR 3: %s: the other currency is not proven", (_, rows) => {
    const result = search(rows);
    expect(openFields(result)).toContain("amount");
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
  });
});

/** The balance of the statement of `AMOUNTS` after a row, in cents. */
const held = (row: number) => AMOUNTS.slice(0, row + 1).reduce((sum, amount) => sum + amount, 100_000);

/** «date; text; amount; balance», then the columns of `more`, under the header. */
function beside(header: readonly string[], more: (row: number) => readonly string[]): string[][] {
  const rows = statement(AMOUNTS).map((row, i) => [...row, ...more(i)]);
  return [["Date", "Text", "Amount HUF", "Balance HUF", ...header], ...rows];
}

/** A second money: its amounts differ from the first one's on every row. */
const other = (i: number) => (i % 2 === 0 ? -1 : 1) * (700 + i * 13);
const otherBalance = (i: number) =>
  money(900_000 + Array.from({ length: i + 1 }, (_, k) => other(k)).reduce((a, b) => a + b));

describe("a balance the amounts do not move", () => {
  it.each([
    ["the same as the balance less a hold", (i: number) => money(held(i) - 20_000)],
    ["with a hold that changes on two rows", (i: number) => money(held(i) - (i === 4 || i === 11 ? 500 : 0))],
  ])("ENG-06@engine FR 3: an available balance %s keeps the proof", (_, available) => {
    const result = search(beside(["Available balance"], (i) => [available(i)]));
    expect(result.amount).toBe(2);
    // Two columns that both hold leave only the balance open.
    expect(openFields(result).filter((field) => field !== "balance")).toEqual([]);
    expect(signed(result)).toEqual(AMOUNTS.map((cents) => (cents / 100).toFixed(2)));
  });

  it.each([
    ["on every row", otherBalance],
    ["once", (i: number) => (i === 7 ? otherBalance(i) : "")],
    ["on two rows that are apart", (i: number) => (i === 3 || i === 12 ? otherBalance(i) : "")],
    ["on most rows as a mark of an unread cell", (i: number) => (i === 0 ? otherBalance(i) : "?")],
  ])("ENG-06@engine FR 3: a second balance printed %s: nothing is proven", (_, balance) => {
    const result = search(
      beside(["Amount EUR", "Balance EUR"], (i) => [i % 3 === 0 ? "?" : money(other(i)), balance(i)]),
    );
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
    expect(openFields(result)).toContain("amount");
  });

  it("ENG-06@engine FR 3: a second balance that stands still on the rows it is printed on proves nothing", () => {
    const rows = beside(["Balance EUR"], (i) => [i < 3 ? "9 000,00" : ""]);
    expect(search(rows).amount).toBeNull();
  });

  it("ENG-06@engine FR 3: a person's roles are read though another balance stays", () => {
    const rows = beside(["Balance EUR"], (i) => [otherBalance(i)]);
    const result = search(rows, { answers: { table: 1, roles: { amount: 2, balance: 3 } } });
    expect(result.amount).toBe(2);
    expect(result.reading!.operations).toHaveLength(AMOUNTS.length);
  });
});

describe("money where no link checks it", () => {
  /** «date; fee; debit; credit; balance»; only the first row, before the first link, has the fee. */
  function feeFirst(fee: string): string[][] {
    let balance = 100_000;
    const rows = AMOUNTS.map((amount, i) => {
      balance += amount - (i === 0 ? 95 : 0);
      const sides = amount < 0 ? [money(-amount), "0,00"] : ["0,00", money(amount)];
      return [day(i), i === 0 ? fee : "0,00", ...sides, money(balance)];
    });
    return [["Date", "Fee", "Debit", "Credit", "Balance"], ...rows];
  }

  it.each(["0,95", "0,95x", "?"])(
    "ENG-06@engine FR 3: a fee «%s» on the oldest row: the pair is not proven",
    (fee) => {
      const result = search(feeFirst(fee));
      expect(result.amount).toBeNull();
      expect(result.reading).toBeNull();
    },
  );

  it("ENG-06@engine FR 3: a column of signs on the oldest row: the debit is not proven", () => {
    const rows = statement(AMOUNTS.map((amount) => -Math.abs(amount))).map(
      ([date, text, amount, balance], i) => [date!, text!, amount!.slice(1), i === 0 ? "###" : "", balance!],
    );
    const result = search([["Date", "Text", "Debit", "Credit", "Balance"], ...rows]);
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
  });
});
