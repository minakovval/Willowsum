// Random tables with a known truth (ENG-03 FR 3, FR 5): no operation gets a proven direction other than the true one,
// and no row without a direction goes without a mark. PROPERTY_RUNS raises the number of tables for a heavy run.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { decideDirection, type DirectionCell, type DirectionInput, type DirectionRow } from "./decide.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 500);

/** A small seeded generator (mulberry32), so a failure repeats. */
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
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
  };
}

const FORMS = [
  "sign",
  "inverted-sign",
  "columns",
  "marks",
  "one-mark",
  "words",
  "types",
  "mixed-types",
  "neutral-types",
  "unsigned",
] as const;

function table(seed: number) {
  const r = random(seed);
  const form = r.pick(FORMS);
  const count = 1 + r.below(16);
  const pool = r.pick([
    ["1", "2"],
    ["1", "2", "3"],
    ["5", "7", "11", "13", "0.01"],
    ["10", "20", "30", "40", "50"],
  ]);
  const typeSides = [r.chance(2), r.chance(2), r.chance(2), r.chance(2)];
  // Balances left out on many rows, and one amount on all the others: several orders of the rows may add up.
  const sparse = r.chance(4);
  const skew = sparse ? 12 : r.pick([2, 2, 5]);
  const hidden = Array.from({ length: count }, () => sparse && r.chance(3));
  const operations = Array.from({ length: count }, (_, i) => {
    const type = r.below(4);
    const out = form === "types" || form === "neutral-types" ? typeSides[type]! : !r.chance(skew);
    const size = new Decimal(sparse && !hidden[i] ? pool[0]! : r.pick(pool));
    // What the bank calls neutral moves no money here, though its amount is printed.
    const still = form === "neutral-types" && type === 0;
    return { type, out, size, money: still ? new Decimal(0) : out ? size.negated() : size };
  });
  const swapped = r.chance(3);
  const markedSide = r.chance(2);
  const cell = (value: Decimal, word: string | null): DirectionCell => ({
    value,
    sign: value.isNegative() ? "minus" : null,
    word,
  });
  const rows = operations.map(({ type, out, size, money }): Omit<DirectionRow, "balance"> => {
    const word = out ? "DR" : "CR";
    switch (form) {
      case "sign":
        return { cells: [cell(money, null)], type: null };
      case "inverted-sign":
        return { cells: [cell(money.negated(), null)], type: null };
      case "columns":
        return { cells: out !== swapped ? [cell(size, null), null] : [null, cell(size, null)], type: null };
      case "marks":
        return { cells: [cell(size, word)], type: null };
      case "one-mark":
        return { cells: [cell(size, out === markedSide ? word : null)], type: null };
      case "words":
        return { cells: [cell(size, null)], type: out ? "Soll" : "Haben" };
      case "types":
      case "mixed-types":
        return { cells: [cell(size, null)], type: `T${type}` };
      case "neutral-types":
        return { cells: [cell(size, null)], type: type === 0 ? "Neutral" : `T${type}` };
      case "unsigned":
        return { cells: [cell(size, null)], type: null };
    }
  });

  const means = r.pick(["money", "debt"] as const);
  const turn = means === "money" ? 1 : -1;
  const printed = !r.chance(3);
  const before = r.chance(3);
  const opening = new Decimal(r.pick(["0", "100", "-50"]));
  let balance = opening;
  const balances = operations.map(({ money }, i) => {
    const earlier = balance;
    balance = balance.plus(money.times(turn));
    return printed && !hidden[i] ? (before ? earlier : balance) : null;
  });
  // Noise a real file has: a balance left out or misprinted.
  const spoiled = r.below(count);
  const noise = r.below(8);
  if (noise === 0) balances[spoiled] = null;
  // A misprint that no row's amount explains. One of exactly twice an amount at an end of the chain reads as a row of
  // the other direction: no check of the balances can tell those two files apart.
  if (noise === 1 && balances[spoiled]) balances[spoiled] = balances[spoiled].plus("0.003");

  let made = rows.map((row, i) => ({ ...row, balance: balances[i]! }));
  let truth = operations.map(({ money }) => money);
  const newest = r.chance(2);
  let day = 1;
  let dates = made.map(() => `2026-01-${String((day += r.below(2))).padStart(2, "0")}`);
  if (newest) {
    made = made.reverse();
    truth = truth.reverse();
    dates = dates.reverse();
  }
  const ends = r.chance(3);
  const input: DirectionInput = {
    rows: made,
    headers:
      form === "columns"
        ? r.pick([
            ["Debit", "Credit"],
            ["A", "B"],
            ["Credit", "Debit"],
          ])
        : ["Amount"],
    balanceMeans: r.chance(5) ? null : means,
    opening: ends ? opening : null,
    closing: ends ? balance : null,
    headerContradicts: r.chance(10),
    dateColumns: r.chance(5) ? [] : [[dates]],
    others: [],
  };
  return { input, truth };
}

describe("property: a proven direction is the true one", () => {
  it(
    `ENG-03@engine FR 3, FR 5, FR 6: ${RUNS} random tables`,
    { timeout: Math.max(60_000, RUNS * 10) },
    () => {
      const tally = { proven: 0, open: 0, kinds: new Map<string, number>() };
      for (let seed = 1; seed <= RUNS; seed++) {
        const { input, truth } = table(seed);
        const found = decideDirection(input);
        found.rows.forEach((row, i) => {
          if (row.amount === null) {
            if (row.marks.length === 0) expect.fail(`seed ${seed} row ${i}: no direction and no mark`);
            tally.open++;
          }
          if (row.rule.basis !== "proof") {
            // Without a proof a row has no direction.
            if (row.amount !== null) expect.fail(`seed ${seed} row ${i}: a direction without a proof`);
            return;
          }
          if (row.amount === null) return;
          if (!row.amount.equals(truth[i]!))
            expect.fail(`seed ${seed} row ${i}: proven ${row.amount.toFixed()}`);
          tally.proven++;
          const key = `${found.kind} ${row.rule.because}`;
          tally.kinds.set(key, (tally.kinds.get(key) ?? 0) + 1);
        });
      }
      if (process.env.PROPERTY_RUNS) console.log(tally);
      expect(tally.proven).toBeGreaterThan(RUNS / 5);
      expect([...tally.kinds.keys()].length).toBeGreaterThanOrEqual(8);
    },
  );
});
