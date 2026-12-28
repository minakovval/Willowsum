// The sets of roles to try and the cheap tests of them (ENG-06 FR 1, FR 3, FR 4), and the chain of one set of rows.
// Synthetic rows only.
import { performance } from "node:perf_hooks";
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { chainOf, type DirectionInput } from "../direction/decide.ts";
import { findTables } from "../table/find.ts";
import { enumerate, strangeBalances, uncheckedMoney, type AmountColumns } from "./enumerate.ts";
import { AMOUNTS, day, lines, money, statement } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";

const tableOf = (cells: readonly (readonly string[])[]) =>
  readTable(cells, findTables(cells)[0]!, new Set(), undefined);
const found = (cells: readonly (readonly string[])[]) => enumerate(tableOf(cells));
const sets = (cells: readonly (readonly string[])[]) => found(cells).survivors;

const EUR = [-10, -20, 50, -35, -15, 30, -25, -40, 45, -12, -18, 20];
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ".");

/** «date; text; amount HUF; balance HUF; amount EUR; balance EUR», the HUF figures printed by `huf`. */
function twoCurrencies(huf: (n: number, row: number) => string): string[][] {
  let eur = 1000;
  let balance = 400_000;
  return EUR.map((amount, i) => {
    const own = amount * 400 + Math.sign(amount) * (i + 1);
    eur += amount;
    balance += own;
    return [day(i), "Shop", huf(own, i), huf(balance, i), `${amount},00`, `${eur},00`];
  });
}

/** «date; text; debit; credit; balance»; `both` fills the two columns of that row. */
function pair(both: number | null, credit: (row: number) => string = () => ""): string[][] {
  let balance = 100_000;
  return AMOUNTS.map((amount, i) => {
    balance += amount;
    const sides = amount < 0 ? [money(-amount), credit(i)] : ["", money(amount)];
    const two = amount < 0 ? [money(500 - amount), money(500)] : [money(500), money(500 + amount)];
    return [day(i), "Shop", ...(i === both ? two : sides), money(balance)];
  });
}

describe("the candidate sets", () => {
  it.each([
    ["mostly fill one side", ["5,00;", ";7,00", "3,00;", "2,00;1,00"], true],
    ["fill both sides as often as one", ["5,00;", ";7,00", "3,00;4,00", "2,00;1,00"], false],
    ["never fill the second side alone", ["5,00;", "6,00;", "3,00;", "2,00;1,00"], false],
  ])("ENG-06@engine FR 1: with no balance, two columns whose rows %s", (_, rows, offered) => {
    const cells = lines("Date;Text;Debit;Credit", ...rows.map((row, i) => `${day(i)};Shop;${row}`));
    const { amounts } = found(cells);
    expect(amounts.some((amount) => typeof amount !== "number")).toBe(offered);
  });

  it.each([
    ["read in full", (n: number) => `${n},00`],
    ["ambiguous", grouped],
    ["of two notations", (n: number, i: number) => (i === 1 ? `${n}.00` : i === 3 ? grouped(n) : `${n},00`)],
  ])("ENG-06@engine FR 3: two currencies, the first %s: both readings stay", (_, huf) => {
    expect(sets(twoCurrencies(huf))).toEqual(
      expect.arrayContaining([
        { amount: 2, balance: 3 },
        { amount: 4, balance: 5 },
      ]),
    );
  });

  it.each([
    ["no row of both", pair(null)],
    ["the oldest row of both", pair(0)],
    ["a row of both between two balances", pair(5)],
    ["zeros and a cell that is not read", pair(null, (row) => (row === 3 ? "?" : "0,00"))],
  ])("ENG-06@engine FR 3: a pair with %s stays", (_, rows) => {
    expect(sets(rows)).toContainEqual({ amount: { out: 2, in: 3 }, balance: 4 });
  });

  it("ENG-06@engine FR 3: a side of zeros only is still a side of a pair: its rows are operations", () => {
    const rows = lines(
      "Date; Text; Out; In",
      "13.01.2026; A; ; 0,00",
      "14.01.2026; B; 2,01; ",
      "15.01.2026; C; 8,00; ",
    );
    expect(found(rows).amounts).toContainEqual({ out: 2, in: 3 });
    // A column of zeros beside the amount in the same row is no side.
    const fee = lines("Date; Text; Sum; Fee", "13.01.2026; A; 1,00; 0,00", "14.01.2026; B; 2,01; 0,00");
    expect(found(fee).amounts).not.toContainEqual({ out: 2, in: 3 });
  });

  it("ENG-06@engine FR 3: money beside the amount only in the oldest row makes the pair a rival", () => {
    const rows = statement(AMOUNTS).map(([date, text, amount, balance], i) => [
      date!,
      text!,
      amount!,
      i === 0 ? "9,00" : "",
      balance!,
    ]);
    expect(found(rows).amounts).toContainEqual({ out: 2, in: 3 });
  });

  it("ENG-06@engine edge case 3: a row counter and a named quantity take no role", () => {
    const rows = lines("№; Date; Text; Quantity; Amount").concat(
      AMOUNTS.slice(0, 8).map((amount, i) => [String(i + 1), day(i), "Item", "1", money(amount)]),
    );
    const seen = found(rows);
    expect(seen.amounts).toEqual([4]);
    expect(seen.balances).toEqual([4]);
  });

  it("ENG-06@engine edge case 10: one missing row: no set holds and the break is at its place", () => {
    const rows = statement(AMOUNTS);
    rows.splice(9, 1);
    expect(found(rows)).toMatchObject({ survivors: [], broken: { from: 8, to: 9 } });
  });

  it("ENG-06@engine edge case 11: more holding sets than may be verified spend the bound", () => {
    let moved = 0;
    const rows = statement(AMOUNTS).map((row, i) => {
      moved += AMOUNTS[i]!;
      return [...row, ...Array.from({ length: 25 }, (_, k) => money(200_000 + 100 * k + moved))];
    });
    expect(found(rows)).toMatchObject({ exhausted: true, broken: null });
  });

  it("ENG-06@engine FR 3: 5,000 rows of 12 figure columns, about linear in rows", () => {
    const wide = (count: number) =>
      statement(Array.from({ length: count }, (_, i) => -100 - ((i * 37) % 9001))).map((row, i) => [
        ...row,
        ...Array.from({ length: 10 }, (_, k) => money(1 + ((i * (k + 3)) % 997))),
      ]);
    const timed = (rows: string[][]) => {
      const table = tableOf(rows);
      const start = performance.now();
      const seen = enumerate(table);
      return [seen, performance.now() - start] as const;
    };
    const [, quarter] = timed(wide(1250));
    const [seen, full] = timed(wide(5000));
    expect(seen.survivors).toContainEqual({ amount: 2, balance: 3 });
    expect(full).toBeLessThan(quarter * 10 + 500);
  });
});

/** The statement of `AMOUNTS` with one more column under `header`. */
function beside(header: string, cell: (row: number) => string): string[][] {
  const rows = statement(AMOUNTS).map((row, i) => [...row, cell(i)]);
  return [["Date", "Text", "Amount", "Balance", header], ...rows];
}
const held = (row: number) => AMOUNTS.slice(0, row + 1).reduce((sum, amount) => sum + amount, 100_000);
const own: { amount: AmountColumns; balance: number } = { amount: 2, balance: 3 };
const strange = (cells: readonly (readonly string[])[]) => strangeBalances(tableOf(cells), own);

describe("a balance the amounts of a set do not move", () => {
  it.each([
    ["the balance less a hold", beside("Available balance", (i) => money(held(i) - 20_000))],
    ["a hold that changes once", beside("Available balance", (i) => money(held(i) - (i < 9 ? 0 : 700)))],
    ["a limit on every row", beside("Overdraft balance", () => "500,00")],
    ["a column no header names", beside("Other", (i) => money(i * i + 5))],
  ])("ENG-06@engine FR 3: %s is not strange", (_, cells) => {
    expect(strange(cells)).toEqual([]);
  });

  it.each([
    ["another money", beside("Balance EUR", (i) => money(i * i + 5))],
    ["one printed once", beside("Balance EUR", (i) => (i === 4 ? "77,00" : ""))],
    ["one that stands still on some rows", beside("Balance EUR", (i) => (i < 3 ? "77,00" : ""))],
    ["one that is not read", beside("Balance EUR", (i) => (i === 0 ? "77,00" : "?"))],
    ["signs only", beside("Balance EUR", () => "###")],
  ])("ENG-06@engine FR 3: %s is strange", (_, cells) => {
    expect(strange(cells)).toEqual([4]);
  });

  it("ENG-06@engine FR 3: a set without a balance has none", () => {
    const cells = beside("Balance EUR", (i) => money(i * i + 5));
    expect(strangeBalances(tableOf(cells), { amount: 2, balance: null })).toEqual([]);
  });
});

describe("money in rows no link checks", () => {
  const unchecked = (cell: (row: number) => string, header = "Fee") =>
    uncheckedMoney(tableOf(beside(header, cell)), own);

  it.each([
    ["a fee of the oldest row", (i: number) => (i === 0 ? "0,95" : "0,00")],
    ["a cell that is not read there", (i: number) => (i === 0 ? "?" : "0,00")],
    ["a text that looks like money", (i: number) => (i === 0 ? "0,95 x" : "0,00 x")],
    ["a column of signs", (i: number) => (i === 0 ? "?" : "")],
  ])("ENG-06@engine FR 3: %s is told", (_, cell) => {
    expect(unchecked(cell)).toEqual([4]);
  });

  it.each([
    ["money in a checked row too", (i: number) => (i < 2 ? "0,95" : "")],
    ["zeros", () => "0,00"],
    ["a text with a number inside", (i: number) => (i === 0 ? "Shop 12,50" : "Shop")],
  ])("ENG-06@engine FR 3: %s is not", (_, cell) => {
    expect(unchecked(cell)).toEqual([]);
  });
});

describe("the chain of one set of rows", () => {
  const rows = (balances: readonly (number | null)[], amounts: readonly number[]): DirectionInput => ({
    rows: amounts.map((amount, i) => ({
      cells: [{ value: new Decimal(amount), sign: amount < 0 ? "minus" : null, word: null }],
      type: null,
      balance: balances[i] === null ? null : new Decimal(balances[i]!),
    })),
    headers: ["Amount"],
    balanceMeans: "money",
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: [],
    others: [],
  });
  const amounts = [-10, -25, 40, -15, -30, 55, -5];
  const balances = [990, 965, 1005, 990, 960, 1015, 1010];

  it("ENG-06@engine FR 3: a chain that holds tells its order", () => {
    const chain = chainOf(rows(balances, amounts));
    expect(chain).toMatchObject({ state: "holds", evidential: true });
    expect(chain.holding).toContainEqual({ choice: "as-marked", chronological: [0, 1, 2, 3, 4, 5, 6] });
  });

  it("ENG-06@engine FR 3: one balance changed breaks it, and no balance gives none", () => {
    expect(chainOf(rows(balances.with(3, 1), amounts)).state).toBe("broken");
    expect(
      chainOf(
        rows(
          balances.map(() => null),
          amounts,
        ),
      ),
    ).toMatchObject({ state: "broken", holding: [] });
  });
});
