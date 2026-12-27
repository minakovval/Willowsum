// A state printed on a row of its own, without a figure (ENG-07 FR 10): it is the state of the operation beside it.
// Which side is decided for the whole table and only by proof; without one the rows stay with the operation above, and
// both neighbours are to be looked at. A dated row that has a text too, or stands among operations with states of their
// own, is a record whose amount is missing: its state stays with it. Linear in the rows.
import { knownMeaning, STATE_JOINT } from "./state.ts";

export interface StateRow {
  readonly record: number;
  /** The state cells the row prints itself. */
  readonly parts: readonly string[];
  /** `bare`: no figure; `other`: a printed balance or total. */
  readonly kind: "operation" | "bare" | "other";
  /** It prints a date of its own. */
  readonly dated: boolean;
  /** A text beside its date: an operation whose amount is missing, so it keeps its state and proves no side. */
  readonly described?: boolean;
}

interface Input {
  readonly rows: readonly StateRow[];
  /** States printed outside the data: above the first operation and below the last. */
  readonly before: readonly string[];
  readonly after: readonly string[];
}

export function placeStates({ rows, before, after }: Input) {
  const operations = rows.flatMap((row, i) => (row.kind === "operation" ? [i] : []));
  const parts = rows.map((row) => [...row.parts]);
  const unplaced = new Set<number>();
  if (operations.length === 0) return { parts, unplaced };
  // Each state row stands before the operation of this number.
  const loose: {
    readonly next: number;
    readonly row: number | null;
    readonly parts: readonly string[];
  }[] = [];
  if (before.length > 0) loose.push({ next: 0, row: null, parts: before });
  const own = (at: number) => rows[operations[at]!]!.parts.length > 0;
  /** Every operation beside this place prints a state itself. */
  const taken = (at: number) => (at === 0 || own(at - 1)) && (at === operations.length || own(at));
  /** The operations beside this place are to be looked at; a state that surely passed changes nothing. */
  const doubt = (at: number, said: readonly string[], which: (at: number) => boolean) => {
    if (knownMeaning(said.join(STATE_JOINT)) === "passed") return;
    for (const beside of [at - 1, at]) {
      const i = operations[beside];
      if (i !== undefined && which(beside)) unplaced.add(rows[i]!.record);
    }
  };
  let next = 0;
  rows.forEach((row, i) => {
    if (row.kind === "operation") next++;
    else if (row.kind === "bare" && row.parts.length > 0) {
      // The text may still be a second line of a neighbour that prints no state: that one is to be looked at.
      if (row.described) doubt(next, row.parts, (beside) => !own(beside));
      else if (!(row.dated && taken(next))) loose.push({ next, row: i, parts: row.parts });
    }
  });
  if (after.length > 0) loose.push({ next: operations.length, row: null, parts: after });
  let [aboveIt, belowIt] = [false, false];
  for (const { next: at } of loose) {
    // Beside operations with states of their own nothing tells the side, at an end of the table too.
    if (taken(at)) continue;
    if (at === 0) aboveIt = true;
    else if (at === operations.length) belowIt = true;
    else if (own(at - 1) !== own(at)) {
      if (own(at)) belowIt = true;
      else aboveIt = true;
    }
  }
  // Rows of a state stand above their operation, or below it.
  const side = aboveIt === belowIt ? null : aboveIt ? "above" : "below";
  const earlier = operations.map((): string[] => []);
  const later = operations.map((): string[] => []);
  for (const { next: at, row, parts: said } of loose) {
    const down = at === 0 || (side === "above" && at < operations.length);
    const target = down ? at : at - 1;
    const into = down ? earlier[target]! : later[target]!;
    for (const part of said) into.push(part);
    if (row !== null) parts[row] = [];
    if (side === null || taken(at)) doubt(at, said, () => true);
  }
  operations.forEach((row, at) => {
    parts[row] = [...earlier[at]!, ...parts[row]!, ...later[at]!];
  });
  return { parts, unplaced };
}
