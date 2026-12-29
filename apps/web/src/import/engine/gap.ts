import { Decimal } from "@willowsum/domain-kernel";
import { isDecimalText } from "./cardModel.ts";
import type { EngineRow } from "./readingApi.ts";

/** An operation the running balance does not lead to, the operation before it in time and the balance it asks for. */
export interface Break {
  readonly record: number;
  readonly after: number;
  readonly expected: string;
}

/** `debt`: the amount is taken from the balance; `pairs`: how many could be compared; `starts`: the tables. */
function breaksOf(rows: readonly EngineRow[], starts: readonly number[], debt: boolean) {
  const breaks: Break[] = [];
  const table = (row: EngineRow) => starts.filter((n) => n <= row.record).length;
  let pairs = 0;
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1]!;
    const row = rows[i]!;
    // A fee, a row still pending or a sum counted at a rate moves the money in a way the three figures do not show.
    if (before.balance === null || row.balance === null || row.amount === null) continue;
    if (row.fee !== null || row.pending || before.pending || row.rateDate !== null) continue;
    if (table(before) !== table(row)) continue;
    if (![before.balance, row.balance, row.amount].every(isDecimalText)) continue;
    pairs++;
    const balance = new Decimal(before.balance);
    const expected = debt ? balance.minus(row.amount) : balance.plus(row.amount);
    if (!expected.equals(row.balance))
      breaks.push({ record: row.record, after: before.record, expected: expected.toFixed() });
  }
  return { breaks, pairs };
}

/**
 * Where the balance breaks: of both orders of time and both signs of the amount, the one reading that fits clearly
 * best. None (a tie, or half of the pairs off) — the rows are only shown, nothing is claimed.
 */
export function gapsOf(rows: readonly EngineRow[], starts: readonly number[]): readonly Break[] {
  const [best, next] = [rows, [...rows].reverse()]
    .flatMap((ordered) => [false, true].map((debt) => breaksOf(ordered, starts, debt)))
    .sort((a, b) => a.breaks.length - b.breaks.length);
  const clear = best!.breaks.length < next!.breaks.length && best!.breaks.length * 2 < best!.pairs;
  return clear ? best!.breaks : [];
}
