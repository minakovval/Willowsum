// Round 2 of the security review of #2584: no set with unread cells is dropped. Synthetic data only.
import { describe, expect, it } from "vitest";

import { day, openFields, search } from "./fixtures.test-helper.ts";

const EUR = [-10, -20, 50, -35, -15, 30, -25, -40, 45, -12, -18, 20];
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ".");

/** «date; text; debit HUF; credit HUF; balance HUF; amount EUR; balance EUR»: a side without money prints a zero. */
function pairWithZeros(zero: (row: number) => string): string[][] {
  let eur = 1000;
  let huf = 400_000;
  return EUR.map((amount, i) => {
    const own = amount * 400 + Math.sign(amount) * (i + 1);
    eur += amount;
    huf += own;
    const sides = own < 0 ? [grouped(-own), "0"] : [zero(i), `${own},00`];
    return [day(i), "Shop", ...sides, `${huf},00`, `${amount},00`, `${eur},00`];
  });
}

/** «date; text; amount HUF; balance HUF; amount EUR; balance EUR»: the HUF cells that are read run -1, -2, -3. */
function readCellsInSteps(): string[][] {
  const own = [-3999, -7998, -13_997, 20_004, -5995, -1, -2, -3, -4791, -7190, 8002, -4803];
  let eur = 1000;
  let huf = 400_000;
  return EUR.map((amount, i) => {
    const moved = own[i]!;
    eur += amount;
    huf += moved;
    const cell = moved > -10 && moved < 0 ? `${moved}${moved === -2 ? "," : "."}00` : grouped(moved);
    return [day(i), "Shop", cell, `${huf},00`, `${amount},00`, `${eur},00`];
  });
}

/** The same columns; only the HUF balance is ambiguous, and one cell of it, 500, reads the same both ways. */
function openBalance(): string[][] {
  let eur = 1000;
  let huf = 26_518;
  return EUR.map((amount, i) => {
    const own = amount * 400 + Math.sign(amount) * (i + 1);
    eur += amount;
    huf += own;
    return [day(i), "Shop", `${own},00`, grouped(huf), `${amount},00`, `${eur},00`];
  });
}

describe("no set with unread cells is dropped", () => {
  it.each([
    ["ambiguous debits beside zeros", pairWithZeros(() => "0")],
    ["conflicting debits beside zeros", pairWithZeros((i) => (i === 2 ? "0,00" : "0.00"))],
    ["read cells that look like row numbers", readCellsInSteps()],
    ["only the balance ambiguous", openBalance()],
  ])("ENG-06@engine FR 3: two currencies, %s: the amount stays open", (_, rows) => {
    const result = search(rows);
    expect(openFields(result)).toContain("amount");
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
  });
});
