// ENG-06@engine FR 3: operations printed with one date and time may be listed in another order than the one the balance
// column follows. Within a run of neighbouring rows of one moment an order is found in which every link holds: each row
// leads from «balance − change» to «balance», and the order is a path that takes every row once (an Euler path). Linear,
// deterministic, no search over permutations. No row is dropped or changed; where no path exists the file order stays.
import type { Decimal } from "@willowsum/domain-kernel";

import type { LedgerRecord } from "../ledger.ts";

/** A row in the order of the chain: its balance is the one before it in that order plus its change. */
export interface TiedRow {
  /** The printed date and time; rows without one never move. */
  readonly moment?: string | undefined;
  /** Rows of different parts are never mixed. */
  readonly part: string;
  readonly balance: Decimal | null;
  /** What the row may do to the balance: one change, two where its side is open, none where it has no amount. */
  readonly changes: readonly Decimal[];
}

export interface Tied {
  readonly sequence: readonly number[];
  /** Rows of a run that had to be reordered: the links that close on them are no evidence (FR 4). */
  readonly moved: ReadonlySet<number>;
  /** Rows of a run with open sides whose order cannot be told, and the row after it: a break there proves nothing. */
  readonly doubtful: ReadonlySet<number>;
}

const NONE: ReadonlySet<number> = new Set();
const keyOf = (value: Decimal): string => value.toFixed();

const sameMoment = (a: TiedRow, b: TiedRow | undefined): boolean =>
  a.moment !== undefined && a.moment === b?.moment && a.part === b.part;

/** Where the run that starts at `from` ends (exclusive). */
function endOfRun(rows: readonly TiedRow[], from: number): number {
  let end = from + 1;
  while (end < rows.length && sameMoment(rows[from]!, rows[end])) end++;
  return end;
}

const linkable = (row: TiedRow): boolean => row.balance !== null && row.changes.length > 0;
const before = (row: TiedRow): string => keyOf(row.balance!.minus(row.changes[0]!));

/** The one value more rows leave than reach: where a path over these signed rows has to start. */
function openStart(run: readonly TiedRow[]): string | null {
  const left = new Map<string, number>();
  for (const row of run) {
    left.set(before(row), (left.get(before(row)) ?? 0) + 1);
    left.set(keyOf(row.balance!), (left.get(keyOf(row.balance!)) ?? 0) - 1);
  }
  for (const [value, count] of left) if (count > 0) return value;
  return null;
}

/** The values the rows after a run may start from: what a run without a balance before it should end on. */
function demanded(rows: readonly TiedRow[], from: number, part: string): readonly string[] {
  const next = rows[from];
  if (!next || next.part !== part) return [];
  const run = rows.slice(from, endOfRun(rows, from));
  if (!run.every((row) => linkable(row) && row.changes.length === 1)) return [];
  const start = openStart(run);
  return start === null ? run.map(before) : [start];
}

/** Whether the file order holds every link of the run. */
function holds(run: readonly TiedRow[], previous: Decimal | null): boolean {
  let at = previous;
  return run.every((row) => {
    const from = at;
    at = row.balance;
    return from === null || row.changes.some((change) => from.plus(change).equals(row.balance!));
  });
}

/** Hierholzer over signed rows: the path from `start` that takes every row, or null. */
function path(run: readonly TiedRow[], start: string): readonly number[] | null {
  const froms = run.map(before);
  const tos = run.map((row) => keyOf(row.balance!));
  const leaving = new Map<string, number[]>();
  // Taken from the end, so that rows leave a value in the order of the file.
  for (let i = run.length - 1; i >= 0; i--) {
    const rows = leaving.get(froms[i]!);
    if (rows) rows.push(i);
    else leaving.set(froms[i]!, [i]);
  }
  const stack: { readonly at: string; readonly row: number }[] = [{ at: start, row: -1 }];
  const back: number[] = [];
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const row = leaving.get(top.at)?.pop();
    if (row === undefined) {
      stack.pop();
      if (top.row >= 0) back.push(top.row);
    } else stack.push({ at: tos[row]!, row });
  }
  const order = back.reverse();
  const whole =
    order.length === run.length &&
    order.every((row, i) => froms[row] === (i === 0 ? start : tos[order[i - 1]!]));
  return whole ? order : null;
}

/**
 * Rows whose side is open: the order is taken step by step, only while one row can be the next one, so that every side
 * it reads is forced. `open` where two could: then the order cannot be told.
 */
function forced(run: readonly TiedRow[], previous: Decimal | null): readonly number[] | "open" | null {
  const froms = run.map((row) => new Set(row.changes.map((change) => keyOf(row.balance!.minus(change)))));
  // Rows with the same printed figures, and the change each was given: they have to read the same.
  const figures = run.map((row) => `${keyOf(row.balance!)} ${row.changes.map(keyOf).sort().join(" ")}`);
  // By the value a row may leave, then by its figures: a queue in file order, each used row passed over once.
  const leaving = new Map<string, Map<string, { readonly rows: number[]; head: number }>>();
  froms.forEach((values, i) => {
    for (const value of values) {
      let groups = leaving.get(value);
      if (!groups) leaving.set(value, (groups = new Map()));
      const group = groups.get(figures[i]!);
      if (group) group.rows.push(i);
      else groups.set(figures[i]!, { rows: [i], head: 0 });
    }
  });
  const used = new Set<number>();
  const order: number[] = [];
  let at = previous === null ? null : keyOf(previous);
  const given = new Map<string, string>();
  let alike = true;
  const take = (row: number) => {
    const change = at === null ? "" : keyOf(run[row]!.balance!.minus(at));
    if ((given.get(figures[row]!) ?? change) !== change) alike = false;
    given.set(figures[row]!, change);
    used.add(row);
    order.push(row);
    at = keyOf(run[row]!.balance!);
  };
  if (at === null) {
    const printed = new Map<string, number>();
    for (const row of run) printed.set(keyOf(row.balance!), (printed.get(keyOf(row.balance!)) ?? 0) + 1);
    // The first row is the one no other row of the run leads to.
    const firsts = [...run.keys()].filter((i) =>
      [...froms[i]!].every(
        (value) => (printed.get(value) ?? 0) - (value === keyOf(run[i]!.balance!) ? 1 : 0) < 1,
      ),
    );
    if (firsts.length !== 1) return firsts.length === 0 ? "open" : null;
    take(firsts[0]!);
  }
  while (order.length < run.length) {
    const groups = leaving.get(at!);
    let next: number | null = null;
    for (const [own, group] of groups ?? []) {
      while (group.head < group.rows.length && used.has(group.rows[group.head]!)) group.head++;
      if (group.head === group.rows.length) groups!.delete(own);
      // Only rows with the same figures may take each other's place.
      else if (next !== null) return "open";
      else next = group.rows[group.head]!;
    }
    if (next === null) return null;
    take(next);
  }
  // The same figures given two sides: which description took which cannot be told.
  return alike ? order : "open";
}

/** The order of one run: null where the file order stays, `open` where it cannot be told. */
function orderOfRun(
  run: readonly TiedRow[],
  previous: Decimal | null,
  next: () => readonly string[],
): readonly number[] | "open" | null {
  const signed = run.every((row) => row.changes.length === 1);
  if (!signed) {
    // Sides are open: the listed order proves them only where no other order holds too (FR 3).
    const found = forced(run, previous);
    return found === "open" || !holds(run, previous) ? found : null;
  }
  if (holds(run, previous)) {
    // A closed circuit with nothing before it may start anywhere: it starts where the next link demands.
    if (previous !== null || openStart(run) !== null) return null;
    const wanted = next();
    if (wanted.includes(keyOf(run.at(-1)!.balance!))) return null;
  }
  let start = previous === null ? openStart(run) : keyOf(previous);
  if (start === null) {
    const own = new Set(run.map(before));
    start = next().find((value) => own.has(value)) ?? before(run[0]!);
  }
  return path(run, start);
}

/** The rows of `sequence` (in the order of the chain) with each run of one moment in the order its balances follow. */
export function orderTies(sequence: readonly number[], rowAt: (row: number) => TiedRow): Tied {
  const rows = sequence.map(rowAt);
  if (!rows.some((row, i) => i > 0 && sameMoment(row, rows[i - 1])))
    return { sequence, moved: NONE, doubtful: NONE };
  const order = [...sequence];
  const moved = new Set<number>();
  const doubtful = new Set<number>();
  // The balance before the row at hand, as far as it is known.
  let previous: Decimal | null = null;
  let part: string | null = null;
  for (let from = 0; from < rows.length;) {
    const row = rows[from]!;
    if (row.part !== part) {
      part = row.part;
      previous = null;
    }
    const end = endOfRun(rows, from);
    const run = rows.slice(from, end);
    if (run.length > 1 && run.every(linkable)) {
      const found = orderOfRun(run, previous, () => demanded(rows, end, row.part));
      let last = run.at(-1)!;
      if (found === "open") {
        for (const id of sequence.slice(from, end)) doubtful.add(id);
        if (rows[end]?.part === row.part) doubtful.add(sequence[end]!);
      } else if (found) {
        found.forEach((at, i) => {
          order[from + i] = sequence[from + at]!;
          moved.add(sequence[from + at]!);
        });
        last = run[found.at(-1)!]!;
      }
      previous = last.balance;
    } else {
      for (const one of run) {
        if (one.balance !== null) previous = one.balance;
        else previous = previous && one.changes.length === 1 ? previous.plus(one.changes[0]!) : null;
      }
    }
    from = end;
  }
  return { sequence: order, moved, doubtful };
}

/**
 * Whether these rows run one way through the file, up or down by their index. Rows of one moment may stand in any order
 * among themselves, so their pairs say nothing.
 */
export function oneWay(
  order: readonly number[],
  momentOf: (record: number) => string | undefined,
): { readonly rising: boolean; readonly falling: boolean } {
  let rising = true;
  let falling = true;
  order.forEach((record, i) => {
    if (i === 0) return;
    const previous = order[i - 1]!;
    const moment = momentOf(record);
    if (moment !== undefined && moment === momentOf(previous)) return;
    rising &&= record > previous;
    falling &&= record < previous;
  });
  return { rising, falling };
}

const TIME_OF_DAY = /(?<!\d)\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?: ?[AP]M)?/i;
/** Longer cells hold no date. */
const MAX_DATED_CHARS = 64;

/**
 * The printed moment of each row, from the cells of its date columns and its columns of times, each by row. Only a row
 * that prints a time of day has one, and a time that is the same in the whole table (always 00:00) is no time.
 */
export function momentsOf(rows: number, columns: readonly (readonly string[])[]): (string | undefined)[] {
  const timed = columns.filter((column) => {
    const times = new Set<string>();
    for (const cell of column) {
      const time = cell.length <= MAX_DATED_CHARS ? TIME_OF_DAY.exec(cell)?.[0] : undefined;
      if (time !== undefined) times.add(time);
    }
    return times.size > 1;
  });
  return Array.from({ length: rows }, (_, row) =>
    timed.some((column) => TIME_OF_DAY.test(column[row]!.slice(0, MAX_DATED_CHARS)))
      ? columns.map((column) => column[row]!.trim()).join("\n")
      : undefined,
  );
}

/**
 * `orderTies` of ledger records taken oldest first. A balance printed before its operation makes the same equations run
 * backwards.
 */
export function timeOrder(
  records: readonly (
    (Pick<LedgerRecord, "amount" | "balance"> & { readonly moment?: string | undefined }) | undefined
  )[],
  oldestFirst: readonly number[],
  balancePlace: "after" | "before",
  balanceMeans: "money" | "debt",
): Tied {
  if (!oldestFirst.some((index) => records[index]?.moment !== undefined))
    return { sequence: oldestFirst, moved: NONE, doubtful: NONE };
  const back = balancePlace === "before";
  const turned = (balanceMeans === "debt") !== back;
  const tied = orderTies(back ? [...oldestFirst].reverse() : oldestFirst, (index) => {
    const record = records[index];
    const amount = record?.amount ?? null;
    return {
      moment: record?.moment,
      part: "",
      balance: record?.balance ?? null,
      changes: amount === null ? [] : [turned ? amount.negated() : amount],
    };
  });
  return back ? { ...tied, sequence: [...tied.sequence].reverse() } : tied;
}
