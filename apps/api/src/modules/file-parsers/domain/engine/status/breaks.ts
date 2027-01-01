// IMP-17@engine: where the balances printed at the rows stop following the operations, as pairs of neighbouring rows.
// Nothing is guessed: a link counts only when both rows stand beside each other in the file and every figure is known.
import type { Decimal } from "@willowsum/domain-kernel";

import type { BalanceMeaning } from "../direction/decide.ts";
import { timeOrder } from "../facts/ties.ts";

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
  /** The printed date and time of the record, where it prints a time of day. */
  readonly momentOf?: (record: number) => string | undefined;
  /** The moments of the rows that are in no operation: an unread one may stand anywhere among its moment. */
  readonly leftOut?: readonly string[];
}

interface Linked {
  readonly found: readonly BreakPair[];
  readonly links: number;
  /** A link fails among rows of one moment whose order cannot be told: no place is certain then. */
  readonly doubt: boolean;
}

/** The links of the rows, the balance printed after its operation or before it. */
function linked(input: BreakInput, debt: boolean, place: "after" | "before"): Linked {
  const { operations, balanceOf, textOf, rowOf } = input;
  const rows = operations.map((operation) => ({
    ...operation,
    balance: balanceOf(operation.record),
    moment: input.momentOf?.(operation.record),
  }));
  // ENG-06@engine FR 3: rows of one moment follow the balances, in whatever order the file lists them.
  const { sequence } = timeOrder(rows, [...rows.keys()], place, debt ? "debt" : "money");
  // A run of one moment with a figure missing keeps the order of the file, which proves nothing.
  const unread = new Set([
    ...(input.leftOut ?? []),
    ...rows.flatMap((row) => (row.amount && row.balance ? [] : (row.moment ?? []))),
  ]);
  const found: BreakPair[] = [];
  let links = 0;
  let doubt = false;
  for (let i = 1; i < rows.length; i++) {
    // The places stand beside each other in the file; a run of one moment fills the same places in another order.
    const [from, to] = [rowOf(rows[i - 1]!.record), rowOf(rows[i]!.record)];
    if (from === undefined || to === undefined || Math.abs(to - from) !== 1) continue;
    const [first, next] = [rows[sequence[i - 1]!]!, rows[sequence[i]!]!];
    const [before, after] = [first.balance, next.balance];
    if (!before || !after || !first.amount || !next.amount) continue;
    links++;
    const change = place === "after" ? next.amount : first.amount;
    const expected = debt ? before.minus(change) : before.plus(change);
    if (expected.equals(after)) continue;
    const { moment } = next;
    doubt ||=
      (moment !== undefined && moment === first.moment) ||
      [first.moment, moment].some((one) => one !== undefined && unread.has(one));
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
  return { found, links, doubt };
}

const placesOf = ({ found }: Linked): string =>
  found.map((pair) => `${pair.before.record} ${pair.after.record} ${pair.expected}`).join("|");

export function breakPairs(input: BreakInput): Breaks {
  const signs = input.means === null ? [false, true] : [input.means === "debt"];
  const [best, other] = signs
    .map((debt) => linked(input, debt, "after"))
    .sort((a, b) => a.found.length - b.found.length);
  const { found, links, doubt } = best!;
  // Half of the links off, or both signs as good: these balances are not of these amounts.
  if (found.length === 0 || found.length * 2 >= links || other?.found.length === found.length)
    return NO_BREAKS;
  if (doubt) return NO_BREAKS;
  // Balances printed before their operations fit as well or better: the expected one would be of another row.
  const earlier = signs.map((debt) => linked(input, debt, "before"));
  if (earlier.some((way) => way.found.length <= found.length && placesOf(way) !== placesOf(best!)))
    return NO_BREAKS;
  return { count: found.length, pairs: found.slice(0, MAX_PAIRS) };
}
