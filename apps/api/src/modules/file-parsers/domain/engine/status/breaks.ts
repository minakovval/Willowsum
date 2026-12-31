// IMP-17@engine: where the balances printed at the rows stop following the operations, as pairs of neighbouring rows.
// Nothing is guessed: a link counts only when both rows stand beside each other in the file and every figure is known.
import type { Decimal } from "@willowsum/domain-kernel";

import type { BalanceMeaning } from "../direction/decide.ts";

/** The most pairs a reading keeps; `count` says how many there are. */
export const MAX_PAIRS = 50;

export interface BreakRow {
  readonly record: number;
  readonly date: string | null;
  readonly text: string | null;
  /** The signed movement of the account, the fee included. */
  readonly amount: string;
  /** The balance the file prints after it. */
  readonly balance: string;
}

export interface BreakPair {
  readonly before: BreakRow;
  readonly after: BreakRow;
  /** What the file should print after the later operation. */
  readonly expected: string;
  /** The printed balance minus the expected one. */
  readonly difference: string;
}

export interface Breaks {
  // eslint-disable-next-line no-restricted-syntax -- a count of places, not an amount.
  readonly count: number;
  readonly pairs: readonly BreakPair[];
}

export const NO_BREAKS: Breaks = Object.freeze({ count: 0, pairs: Object.freeze([]) });

export interface BreakInput {
  /** The operations in time order, the oldest first. */
  readonly operations: readonly {
    readonly record: number;
    readonly date: string | null;
    readonly amount: Decimal | null;
  }[];
  readonly balanceOf: (record: number) => Decimal | null;
  readonly textOf: (record: number) => string | null;
  /** The place of the record among the data rows of the file. */
  readonly rowOf: (record: number) => number | undefined;
  readonly means: BalanceMeaning | null;
}

function linked(input: BreakInput, debt: boolean) {
  const { operations, balanceOf, textOf, rowOf } = input;
  const found: BreakPair[] = [];
  let links = 0;
  for (let i = 1; i < operations.length; i++) {
    const [first, next] = [operations[i - 1]!, operations[i]!];
    const [from, to] = [rowOf(first.record), rowOf(next.record)];
    if (from === undefined || to === undefined || Math.abs(to - from) !== 1) continue;
    const [before, after] = [balanceOf(first.record), balanceOf(next.record)];
    if (!before || !after || !first.amount || !next.amount) continue;
    links++;
    const expected = debt ? before.minus(next.amount) : before.plus(next.amount);
    if (expected.equals(after)) continue;
    const row = (operation: typeof first, balance: Decimal): BreakRow => ({
      record: operation.record,
      date: operation.date,
      text: textOf(operation.record),
      amount: operation.amount!.toFixed(),
      balance: balance.toFixed(),
    });
    found.push({
      before: row(first, before),
      after: row(next, after),
      expected: expected.toFixed(),
      difference: after.minus(expected).toFixed(),
    });
  }
  return { found, links };
}

export function breakPairs(input: BreakInput): Breaks {
  const signs = input.means === null ? [false, true] : [input.means === "debt"];
  const [best, other] = signs
    .map((debt) => linked(input, debt))
    .sort((a, b) => a.found.length - b.found.length);
  const { found, links } = best!;
  // Half of the links off, or both signs as good: these balances are not of these amounts.
  if (found.length === 0 || found.length * 2 >= links || other?.found.length === found.length)
    return NO_BREAKS;
  return { count: found.length, pairs: found.slice(0, MAX_PAIRS) };
}
