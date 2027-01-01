// The work of one file is bounded by the amount of its text (ARC-06@PoC FR 4, IMP-19@PoC), counted and never timed.
import { describe, expect, it, vi } from "vitest";

import type * as Totals from "../table/totals.ts";
import { AMOUNTS, input, money, statement } from "./fixtures.test-helper.ts";
import { MAX_HELD_DATED, newWork, searchTable } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const words = vi.hoisted(() => ({ long: 0 }));
vi.mock("../table/totals.ts", async (original) => {
  const real = await original<typeof Totals>();
  return {
    ...real,
    wordingOf: (text: string) => {
      if (text.length >= 4_000) words.long++;
      return real.wordingOf(text);
    },
  };
});

const ROWS = 40;
const amounts = Array.from({ length: ROWS }, (_, i) => AMOUNTS[i % AMOUNTS.length]!);
const long = (chars: number, i: number) => `${"payment for goods ".repeat(chars / 18)}${i}`;

/** «date; text; amount» and balances that all hold; the dates read both ways. */
const file = (chars: number, balances = 1) => [
  ["Date", "Payee", "Amount", ...Array.from({ length: balances }, (_, k) => `Balance ${k + 1}`)],
  ...statement(amounts).map(([, payee, amount, balance], i) => [
    `${String(1 + Math.floor(i / 10)).padStart(2, "0")}.${String(1 + (i % 10)).padStart(2, "0")}.2026`,
    chars ? long(chars, i) : payee!,
    amount!,
    ...Array.from({ length: balances }, (_, k) =>
      money(Math.round(Number(balance!.replace(",", ".")) * 100) + k * 100_000),
    ),
  ]),
];

const spent = (cells: string[][]) => {
  const work = newWork({ rows: Number.MAX_SAFE_INTEGER });
  searchTable(input(cells), work);
  return Number.MAX_SAFE_INTEGER - work.rows;
};

describe("work on long cells", () => {
  it("ARC-06@PoC FR 4: the words of a long cell are not read again for every set of columns", () => {
    words.long = 0;
    const work = newWork({ rows: Number.MAX_SAFE_INTEGER });
    readingsToShow(input(file(5_000, 8)), undefined, work);
    // Rows read through ledgers are many times the rows; each long text is read by the table and by the ledgers.
    expect(Number.MAX_SAFE_INTEGER - work.rows).toBeGreaterThan(10 * ROWS);
    expect(words.long).toBeGreaterThan(0);
    expect(words.long).toBeLessThanOrEqual(4 * ROWS);
  });

  it("IMP-19@PoC: rows of ordinary length spend what they count, long ones more", () => {
    const ordinary = spent(file(0));
    expect(spent(file(3_600))).toBe(ordinary);
    expect(spent(file(21_600))).toBe(10 * ordinary);
  });

  it("IMP-19@PoC: a bound spent on long cells asks and never guesses", () => {
    const bound = { rows: 3 * ROWS };
    expect(searchTable(input(file(0)), newWork(bound)).exhausted).toBe(false);
    const cut = searchTable(input(file(21_600)), newWork(bound));
    expect(cut).toMatchObject({ exhausted: true, amount: null, reading: null });
    expect(cut.open.map(({ field }) => field)).toContain("amount");
  });

  it("IMP-19@PoC: the held readings of the dates are bounded, and dropping one changes nothing", () => {
    const cells = file(0, 3);
    const [all, one] = [newWork(), newWork({ heldDated: 1 })];
    const shown = readingsToShow(input(cells), undefined, all);
    expect(all.dated.size).toBeGreaterThan(1);
    expect(all.dated.size).toBeLessThanOrEqual(MAX_HELD_DATED);
    expect(readingsToShow(input(cells), undefined, one)).toEqual(shown);
    expect(one.dated.size).toBe(1);
  });
});
