// Round 1 of the review of #2588: the right set stays among the candidates and both guards hold. Synthetic data only.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { enumerate, strangeBalances, uncheckedMoney } from "./enumerate.ts";
import { AMOUNTS, day, money, statement } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";

const tableOf = (cells: readonly (readonly string[])[]) =>
  readTable(cells, findTables(cells)[0]!, new Set(), undefined);

/** «date; text; debit; credit; balance»; the balance is printed where `printed` says. */
function debitCredit(
  sides: readonly (readonly [number, number])[],
  printed: (row: number) => boolean = () => true,
): string[][] {
  let balance = 1_000_000;
  return sides.map(([debit, credit], i) => {
    balance += credit - debit;
    return [
      day(i),
      "Shop",
      debit ? money(debit) : "",
      credit ? money(credit) : "",
      printed(i) ? money(balance) : "",
    ];
  });
}

describe("the right set is not lost", () => {
  it("ENG-06@engine FR 3: a pair with a row of both stays where the balance is printed seldom", () => {
    const sides = Array.from(
      { length: 80 },
      (_, i) => [100 + ((i * 7919) % 9001), i === 25 ? 4321 : 0] as const,
    );
    const { survivors } = enumerate(tableOf(debitCredit(sides, (row) => row % 20 === 0)));
    expect(survivors).toContainEqual({ amount: { out: 2, in: 3 }, balance: 4 });
  });

  it("ENG-06@engine FR 3: a pair stays where an unread debit hides the credit of its row", () => {
    const sides = AMOUNTS.map(
      (amount, i) => [Math.abs(amount), i === 0 ? 90_000 : i === 5 ? 4400 : 0] as const,
    );
    const rows = debitCredit(sides);
    rows[5]![2] = "?";
    expect(enumerate(tableOf(rows)).survivors).toContainEqual({ amount: { out: 2, in: 3 }, balance: 4 });
  });

  it("ENG-06@engine FR 3: a few debits in steps of one are money, not row numbers", () => {
    const sides = Array.from({ length: 10 }, (_, i) =>
      i % 3 === 1 ? ([1000 + 100 * ((i - 1) / 3), 0] as const) : ([0, 3000 + i * 131] as const),
    );
    const cells = [["Date", "Text", "Debit", "Credit", "Balance"], ...debitCredit(sides)];
    expect(enumerate(tableOf(cells)).survivors).toContainEqual({ amount: { out: 2, in: 3 }, balance: 4 });
  });

  it("ENG-06@engine FR 4: an amount equal to the quantity on every row stays an amount", () => {
    const rows = Array.from({ length: 8 }, (_, i) => [day(i), "Ride", "1", "1,00"]);
    expect(enumerate(tableOf([["Date", "Text", "Quantity", "Amount"], ...rows])).amounts).toEqual([3]);
  });
});

describe("the guards", () => {
  it("ENG-06@engine FR 3: another balance printed seldom is strange: its links are too long to tell", () => {
    let balance = 100_000_000;
    const rows = Array.from({ length: 75 }, (_, i) => {
      const amount = -100_000 - ((i * 7_919_333) % 900_001);
      balance += amount;
      return [
        day(i),
        "Shop",
        money(amount),
        money(balance),
        i % 15 === 0 ? money(100_000 + ((i * 37) % 1500)) : "",
      ];
    });
    const cells = [["Date", "Text", "Amount", "Balance", "Balance EUR"], ...rows];
    expect(strangeBalances(tableOf(cells), { amount: 2, balance: 3 })).toEqual([4]);
  });

  it("ENG-06@engine FR 3: a balance that is not read checks no row before the first one that is", () => {
    const rows = statement(AMOUNTS).map(([date, text, amount, balance], i) => [
      date!,
      text!,
      amount!,
      i === 0 ? "?" : balance!,
      i === 1 ? "0,95 x" : "",
    ]);
    const cells = [["Date", "Text", "Amount", "Balance", "Fee"], ...rows];
    expect(uncheckedMoney(tableOf(cells), { amount: 2, balance: 3 })).toEqual([4]);
  });
});
