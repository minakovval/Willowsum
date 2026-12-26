// Random statements with a known truth (ENG-06 FR 3, FR 4): the true reading is never lost, and a wrong role or
// direction is never proven. PROPERTY_RUNS raises the number of files for a heavy run.
import { describe, expect, it } from "vitest";

import { day, money, search, uncovered } from "./fixtures.test-helper.ts";
import type { SearchResult } from "./search.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 150);

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    chance: (n: number) => below(n) === 0,
    pick: <T>(l: readonly T[]): T => l[below(l.length)]!,
  };
}

const FORMS = ["unsigned", "signed", "pair", "marks"] as const;

function file(seed: number) {
  const r = random(seed);
  const form = r.pick(FORMS);
  const count = 2 + r.below(14);
  const newest = r.chance(2);
  const before = r.chance(4);
  const sparse = r.chance(4);
  const zeros = r.chance(3);
  const oneDay = r.chance(8);
  const pool = r.pick([
    [100, 200],
    [100, 250, 375, 5000, 1],
    [999, 1999, 299, 15000, 7, 4321],
  ]);
  let balance = 100_000;
  const rows = Array.from({ length: count }, (_, i) => {
    const value = zeros && i > 1 && r.chance(5) ? 0 : r.chance(2) ? r.pick(pool) : 1 + r.below(20_000);
    // A pair of columns needs money both ways, or it is one column.
    const coming = form === "pair" && i < 2 ? i === 0 : r.chance(4);
    const amount = coming ? value : -value;
    const previous = balance;
    balance += amount;
    const printed = sparse && r.chance(3) && i > 0 && i < count - 1 ? "" : money(before ? previous : balance);
    const size = money(Math.abs(amount));
    const figures =
      form === "unsigned"
        ? [size]
        : form === "signed"
          ? [money(amount)]
          : form === "pair"
            ? amount < 0
              ? [size, ""]
              : ["", size]
            : [size, amount < 0 ? "DR" : "CR"];
    return { amount, cells: [day(oneDay ? 0 : i), "Shop", ...figures, printed] };
  });
  if (newest) rows.reverse();
  return { form, rows };
}

const width = (form: string) => (form === "pair" || form === "marks" ? 4 : 3);

const columnsOf = (form: string) => (form === "pair" ? { out: 2, in: 3 } : 2);

function check(result: SearchResult, form: string, amounts: readonly number[]): void {
  const balance = width(form);
  const truth = columnsOf(form);
  expect(uncovered(result)).toEqual([]);
  if (result.amount !== null) expect(result.amount).toEqual(truth);
  else {
    const field = result.open.find((open) => open.field === "amount")!;
    expect(field.variants).toContainEqual(truth);
  }
  if (result.balance !== null) expect(result.balance).toBe(balance);
  result.reading?.operations.forEach((operation, i) => {
    if (operation.amount !== null) expect(operation.amount.toFixed(2)).toBe((amounts[i]! / 100).toFixed(2));
  });
}

describe("property: random statements", () => {
  it("ENG-06@engine FR 3: the true reading stays, and nothing wrong is proven", () => {
    let proven = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const { form, rows } = file(seed);
      const result = search(rows.map((row) => row.cells));
      // With the roles told there is a reading to check also where the search proves none.
      const roles = { amount: columnsOf(form), balance: width(form) };
      const told = search(
        rows.map((row) => row.cells),
        { answers: { table: result.table, roles } },
      );
      expect({ seed, uncovered: uncovered(told) }).toEqual({ seed, uncovered: [] });
      try {
        check(
          result,
          form,
          rows.map((row) => row.amount),
        );
      } catch (error) {
        throw new Error(`seed ${seed} (${form}): ${(error as Error).message}`, { cause: error });
      }
      if (result.amount !== null) proven++;
    }
    // The property means nothing if the search proves nothing.
    expect(proven).toBeGreaterThan(RUNS / 5);
  });

  it("ENG-06@engine FR 3: with one balance changed the chain proves nothing", () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const { form, rows } = file(seed);
      const column = width(form);
      const printed = rows.filter((row) => row.cells[column] !== "");
      const changed = printed[random(seed + 1).below(printed.length)]!;
      changed.cells[column] = money(77_777_700 + seed);
      const result = search(rows.map((row) => row.cells));
      expect({ seed, uncovered: uncovered(result) }).toEqual({ seed, uncovered: [] });
      const proofs = [...result.columns, ...(result.direction?.rows.map((row) => row.rule) ?? [])].filter(
        (rule) => rule.because === "balance-chain",
      );
      expect({ seed, proofs: proofs.length }).toEqual({ seed, proofs: 0 });
    }
  });
});
