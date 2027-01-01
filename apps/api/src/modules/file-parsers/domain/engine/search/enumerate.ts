// The sets of roles to try and the cheap test of their balance chain (ENG-06 FR 3). The test only drops a set that
// surely breaks: it takes any sign for an amount and leaves the verdict to the ledger and `decideDirection`. The search
// is bounded by the number of checked sets, never by time, so one file always gives one result.
import { Decimal } from "@willowsum/domain-kernel";

import { sideOfHeader } from "../direction/words.ts";
import type { Figure, Table } from "./roles.ts";

/** A walk of one set in one order of the rows, or the look at one pair of columns, is one checked set. */
export const MAX_CHECKED_SETS = 20_000;
/** Each set that passes the cheap test costs a ledger of the whole table. */
export const MAX_VERIFIED_SETS = 24;
/** Sets walked to their end to find where a chain breaks. */
const MAX_BREAK_SETS = 1_000;
/** Work of one search, counted and not timed. Past these rows no more sets are walked. */
export const MAX_WALKED_ROWS = 40_000_000;
/** Past these additions a link of several rows is only compared with the total of its amounts, which drops no true set. */
const MAX_ALL_ADDITIONS = 4_000_000;

/** Walked rows left to all searches of one call; `cut`: something was left undone for want of work. */
export interface SharedWalk {
  walked: number;
  cut: boolean;
}

interface Budget {
  rows: number;
  additions: number;
}
const newBudget = (): Budget => ({ rows: MAX_WALKED_ROWS, additions: MAX_ALL_ADDITIONS });

/** The place of a column in its table, not a figure of it. */
export type ColumnIndex = number;
/** One amount column, or a pair of them. */
export type AmountColumns = number | { readonly out: number; readonly in: number };
export interface RoleSet {
  readonly amount: AmountColumns;
  readonly balance: ColumnIndex | null;
}

export const columnsOfAmount = (amount: AmountColumns): readonly number[] =>
  typeof amount === "number" ? [amount] : [amount.out, amount.in];

const isPair = (amount: AmountColumns, pair: Exclude<AmountColumns, number>): boolean =>
  typeof amount !== "number" && amount.out === pair.out && amount.in === pair.in;

export interface Broken {
  /** The two records with printed balances between which the chain breaks. */
  readonly from: number;
  readonly to: number;
}

interface Walk {
  readonly holds: boolean;
  /** Links with money in them that hold. */
  readonly held: number;
  readonly links: number;
  /** Links of one row, which that row's amount fits exactly. */
  readonly tight: number;
  /**
   * Every link is one row with at most one amount: several amounts may hold only because their signs are free, and in a
   * link of several rows another column may move money there and back.
   */
  readonly exact: boolean;
  /** An amount or a balance is not read: a chain without a break may still be the true one. */
  readonly untold: boolean;
  readonly broken: Broken | null;
  /** The balance at the break minus what the amounts give, in the scaled units. */
  readonly off: bigint;
}

/** Figures of a column as integers of one scale; `undefined` for a cell that is not read. */
type Scaled = readonly (bigint | null)[];

export function scaledColumns(table: Table): ReadonlyMap<number, Scaled> {
  let places = 0;
  for (const { values } of table.figures.values()) {
    for (const value of values) if (value) places = Math.max(places, value.decimalPlaces());
  }
  return new Map(
    [...table.figures].map(([column, { values }]) => [
      column,
      values.map((value) => (value === null ? null : BigInt(value.toFixed(places).replace(".", "")))),
    ]),
  );
}

/** The fee column the cheap test reads beside these amounts: one, in their money. */
const feesBeside = (
  table: Table,
  scaled: ReadonlyMap<number, Scaled>,
  own: readonly number[],
): Scaled | null => {
  const [column] = table.fees;
  return column === undefined || table.feeDoubt || own.includes(column) ? null : scaled.get(column)!;
};

const size = (value: bigint): bigint => (value < 0n ? -value : value);

/** Beyond this many signed sums of one link it is taken to fit. */
const MAX_SUMS = 2_048;

interface Pending {
  readonly amount: bigint;
  /** The row may be no operation. */
  readonly optional: boolean;
}

/** Whether these amounts, each with any sign, can add up to the change. A row that may be no operation may move nothing. */
function fits(change: bigint, rows: readonly Pending[], budget: Budget): boolean {
  if (rows.length === 0) return change === 0n;
  const [first] = rows as [Pending];
  if (rows.length === 1) return size(change) === first.amount || (first.optional && change === 0n);
  let sums = new Set([0n]);
  // Equal amounts make few sums but many rows: the additions are bounded too.
  let work = 0;
  for (const { amount, optional } of rows) {
    const next = new Set(optional ? sums : []);
    for (const sum of sums) next.add(sum + amount).add(sum - amount);
    work += next.size;
    budget.additions -= next.size;
    if (work > 2 * MAX_SUMS || budget.additions <= 0) {
      return size(change) <= rows.reduce((all, row) => all + row.amount, 0n);
    }
    sums = next;
  }
  return sums.has(change);
}

/** The parts of this balance column, where it prints a running balance of each currency. */
const partsOf = (table: Table, balance: ColumnIndex): readonly string[] | null =>
  table.split?.balance === balance ? table.split.parts : null;

/** The rows of one part together, each in its file order: a link never joins two parts. */
function partOrder(rows: number, parts: readonly string[] | null): readonly number[] | null {
  if (!parts) return null;
  return [...Array(rows).keys()].sort((a, b) => parts[a]!.localeCompare(parts[b]!) || a - b);
}

/** `heldLinks` of one set, with the figures scaled for it. */
export const heldOf = (table: Table, amounts: readonly ColumnIndex[], balance: ColumnIndex) =>
  heldLinks(table, scaledColumns(table), amounts, balance, partsOf(table, balance));

/** The links of these amounts that hold, the better of the two orders of the rows. */
export function heldLinks(
  table: Table,
  scaled: ReadonlyMap<number, Scaled>,
  amounts: readonly ColumnIndex[],
  balance: ColumnIndex,
  parts: readonly string[] | null,
): { readonly held: number; readonly links: number } {
  const budget = newBudget();
  const walks = [false, true].map((reverse) =>
    walk(
      table,
      amounts.map((column) => scaled.get(column)!),
      amounts.map((column) => table.figures.get(column)!.unread),
      scaled.get(balance)!,
      table.figures.get(balance)!.unread,
      reverse,
      true,
      budget,
      feesBeside(table, scaled, amounts),
      parts,
    ),
  );
  return walks[0]!.held >= walks[1]!.held ? walks[0]! : walks[1]!;
}

/** Whether the amounts of a link can make this change, its fees beside them or not. */
const moves = (change: bigint, pending: readonly Pending[], fee: bigint, budget: Budget): boolean =>
  fits(change, pending, budget) ||
  (fee !== 0n && (fits(change + fee, pending, budget) || fits(change - fee, pending, budget)));

interface Columns {
  readonly table: Table;
  readonly amounts: readonly Scaled[];
  readonly unread: readonly (readonly boolean[])[];
  readonly balance: Scaled;
  readonly fees: Scaled | null;
  readonly parts: readonly string[] | null;
  readonly budget: Budget;
}

/**
 * The neighbouring rows of one moment from place `from`, which may be listed in another order (ENG-06 FR 3). `ends` is
 * given only where the listed order does not hold and another still may: each balance before a row, with any sign, is
 * the one before the run or that of another of its rows. Where nothing stands before the run, one row may be its first.
 * A condition every true order meets, checked in linear work.
 */
function runOfMoment(
  { table, amounts, unread, balance, fees, parts, budget }: Columns,
  rowAt: (place: number) => number,
  from: number,
  rows: number,
  before: ReadonlySet<bigint> | null,
): { readonly end: number; readonly ends: ReadonlySet<bigint> | null } {
  const moment = table.moments[rowAt(from)];
  const part = parts?.[rowAt(from)];
  let end = from + 1;
  while (end < rows && table.moments[rowAt(end)] === moment && parts?.[rowAt(end)] === part) end++;
  const no = { end, ends: null };
  if (end - from < 2) return no;
  const run: { printed: bigint; sizes: bigint[]; fee: bigint }[] = [];
  const printed = new Map<bigint, number>();
  for (let n = from; n < end; n++) {
    const row = rowAt(n);
    const value = table.unsettled[row] ? null : balance[row];
    if (value === null || value === undefined || unread.some((column) => column[row])) return no;
    const sizes = amounts.map((column) => size(column[row] ?? 0n)).filter((amount) => amount !== 0n);
    run.push({ printed: value, sizes, fee: size(fees?.[row] ?? 0n) });
    printed.set(value, (printed.get(value) ?? 0) + 1);
  }
  // The listed order comes first: where it holds, the run is read like any other rows.
  let at = before;
  const listed = run.every((row) => {
    const sizes = row.sizes.map((amount) => ({ amount, optional: false }));
    const holds = at === null || [...at].some((end) => moves(row.printed - end, sizes, row.fee, budget));
    at = new Set([row.printed]);
    return holds;
  });
  // It holds only if the link after the run does: rows that leave a balance and come back to it may start anywhere.
  const followed = () => {
    const sizes: Pending[] = [];
    let fee = 0n;
    for (let n = end; n < rows && parts?.[rowAt(n)] === part; n++) {
      const row = rowAt(n);
      if (unread.some((column) => column[row])) break;
      for (const column of amounts) {
        const amount = size(column[row] ?? 0n);
        if (amount !== 0n) sizes.push({ amount, optional: table.optional[row]! });
      }
      fee += size(fees?.[row] ?? 0n);
      const next = table.unsettled[row] ? null : balance[row];
      if (next !== null && next !== undefined) return moves(next - run.at(-1)!.printed, sizes, fee, budget);
    }
    return true;
  };
  if (listed && followed()) return no;
  let firsts = before === null ? 1 : 0;
  for (const row of run) {
    let befores = [row.printed];
    for (const amount of row.sizes) befores = befores.flatMap((value) => [value - amount, value + amount]);
    if (row.fee !== 0n) befores = befores.flatMap((value) => [value, value - row.fee, value + row.fee]);
    const led = befores.some(
      (value) => before?.has(value) || (printed.get(value) ?? 0) > (value === row.printed ? 1 : 0),
    );
    if (!led && firsts-- === 0) return no;
  }
  return { end, ends: new Set(printed.keys()) };
}

/** One order of the rows: a link holds when the amounts between two printed balances can make their difference. */
function walk(
  table: Table,
  amounts: readonly Scaled[],
  unread: readonly (readonly boolean[])[],
  balance: Scaled,
  unreadBalance: readonly boolean[],
  reverse: boolean,
  toEnd: boolean,
  budget: Budget,
  fees: Scaled | null,
  parts: readonly string[] | null,
): Walk {
  const rows = table.data.length;
  const order = partOrder(rows, parts);
  let part: string | null = null;
  let since = 0;
  let previous: bigint | null = null;
  let at = 0;
  let pending: Pending[] = [];
  /** The fees of this link: they may stand apart from the amounts, on either side of the balance. */
  let fee = 0n;
  /** An amount of this link is not read: the link cannot be told, so it breaks nothing and holds nothing. */
  let unknown = false;
  let held = 0;
  let links = 0;
  let tight = 0;
  let exact = true;
  let untold = false;
  let broken: Broken | null = null;
  // Whether the holding links add the amounts as printed (+1) or turned round (-1), and the sums at the break.
  let turn = 0;
  let atBreak: { change: bigint; sum: bigint } | null = null;
  let sum = 0n;
  const rowAt = (n: number) => {
    const place = reverse ? rows - 1 - n : n;
    return order ? order[place]! : place;
  };
  /** After a run of one moment that may follow another order: the balances it may end on. */
  let ends: ReadonlySet<bigint> | null = null;
  /** Where the run last looked at ends: no part of it is looked at again. */
  let looked = 0;
  const view = { table, amounts, unread, balance, fees, parts, budget };
  for (let n = 0; n < rows; n++) {
    const row = rowAt(n);
    budget.rows--;
    if (parts && parts[row] !== part) {
      part = parts[row]!;
      previous = null;
      pending = [];
      fee = 0n;
      sum = 0n;
      unknown = false;
      ends = null;
    }
    if (n >= looked && pending.length === 0 && !unknown && table.moments[row] !== undefined) {
      const run = runOfMoment(view, rowAt, n, rows, ends ?? (previous === null ? null : new Set([previous])));
      looked = run.end;
      if (run.ends) {
        budget.rows -= run.end - n - 1;
        ends = run.ends;
        previous = null;
        exact = false;
        n = run.end - 1;
        at = rowAt(n);
        since = n;
        fee = 0n;
        sum = 0n;
        continue;
      }
    }
    if (unread.some((column) => column[row])) unknown = untold = true;
    if (unreadBalance[row]) untold = true;
    // A row that moves both columns of a pair may move them against each other.
    for (const column of amounts) {
      const amount = size(column[row] ?? 0n);
      if (amount !== 0n)
        pending.push({ amount, optional: table.optional[row]! || (table.unsettled[row] ?? false) });
      sum += column[row] ?? 0n;
    }
    fee += size(fees?.[row] ?? 0n);
    // A row that may have moved no money prints a balance that proves nothing.
    const printed = table.unsettled[row] ? null : balance[row];
    if (printed === null || printed === undefined) continue;
    if (ends !== null && !unknown) {
      // Which of them the run ended on is not told: the link breaks nothing while one of them fits, and counts nowhere.
      // No sum of the amounts is longer than their total: told once, not for every end, else the work is a product.
      const most = pending.reduce((all, { amount }) => all + amount, fee);
      if (
        ![...ends].some((end) => size(printed - end) <= most && moves(printed - end, pending, fee, budget))
      ) {
        const [from, to] = [table.data[at]!, table.data[row]!].sort((a, b) => a - b);
        broken ??= { from: from!, to: to! };
        atBreak ??= { change: printed - [...ends][0]!, sum };
        if (!toEnd) break;
      }
    } else if (previous !== null && !unknown) {
      const change = printed - previous;
      const holds = moves(change, pending, fee, budget);
      links++;
      if (pending.length > 1 || n - since > 1) exact = false;
      if (holds && pending.length > 0) held++;
      if (holds && sum !== 0n) turn += change === sum ? 1 : change === -sum ? -1 : 0;
      if (holds && pending.length === 1 && change !== 0n) tight++;
      if (!holds) {
        const [from, to] = [table.data[at]!, table.data[row]!].sort((a, b) => a - b);
        broken ??= { from: from!, to: to! };
        atBreak ??= { change, sum };
        if (!toEnd) break;
      }
    }
    previous = printed;
    ends = null;
    at = row;
    since = n;
    pending = [];
    fee = 0n;
    sum = 0n;
    unknown = false;
  }
  let off = 0n;
  if (atBreak) {
    const [plain, turned] = [atBreak.change - atBreak.sum, atBreak.change + atBreak.sum];
    const nearer = (plain < 0n ? -plain : plain) <= (turned < 0n ? -turned : turned) ? plain : turned;
    off = turn > 0 ? plain : turn < 0 ? turned : nearer;
  }
  return { holds: !broken && held > 0, held, links, tight, exact: exact && !untold, untold, broken, off };
}

/** Header words only order: a named column first, a contradicting one last, then the place in the file. */
const rank = (figure: Figure, role: "amount" | "balance"): number =>
  (figure.hint.contradicts ? 2 : figure.hint[role] ? 0 : 1) * 10_000 + figure.column;

export interface Enumeration {
  /** Every amount of one column or of a pair seen within the bound. */
  readonly amounts: readonly AmountColumns[];
  readonly balances: readonly ColumnIndex[];
  /** The sets the cheap test does not rule out, the best placed first. */
  readonly survivors: readonly RoleSet[];
  /** Where the longest holding or header-backed chain breaks; only without any survivor. */
  readonly broken: Broken | null;
  /** The balance column the broken chain was walked over. */
  readonly breakColumn?: number;
  /** Of `broken`: the balance there minus what the rows give. */
  readonly difference: string | null;
  readonly checked: number;
  readonly exhausted: boolean;
}

export function enumerate(table: Table, shared?: SharedWalk): Enumeration {
  // A fee is no amount of the operations: it is read beside them.
  const usable = [...table.figures.values()].filter(
    (f) => !f.excluded && f.sameAs === f.column && !table.fees.includes(f.column),
  );
  const scaled = scaledColumns(table);
  const byRole = (role: "amount" | "balance") => [...usable].sort((a, b) => rank(a, role) - rank(b, role));
  const singles = byRole("amount");
  const balances = byRole("balance");
  const budget = newBudget();
  const allowed = Math.min(budget.rows, Math.max(0, shared?.walked ?? budget.rows));
  const own = budget.rows;
  budget.rows = allowed;
  let checked = 0;
  let exhausted = false;
  const spend = (): boolean => {
    if (checked >= MAX_CHECKED_SETS || budget.rows <= 0) return !(exhausted = true);
    checked++;
    return true;
  };

  const amounts: AmountColumns[] = [];
  const found: { set: RoleSet; tight: number; exact: boolean; order: number }[] = [];
  const tried: RoleSet[] = [];
  /** False when the bound is spent. */
  const tryBalance = (amount: AmountColumns, balance: ColumnIndex): boolean => {
    const columns = columnsOfAmount(amount);
    const own = columns.map((column) => scaled.get(column)!);
    const unread = columns.map((column) => table.figures.get(column)!.unread);
    const { unread: unreadBalance } = table.figures.get(balance)!;
    let best: number | null = null;
    let exact = true;
    for (const reverse of [false, true]) {
      if (!spend()) return false;
      const fees = feesBeside(table, scaled, columns);
      const walked = walk(
        table,
        own,
        unread,
        scaled.get(balance)!,
        unreadBalance,
        reverse,
        false,
        budget,
        fees,
        partsOf(table, balance),
      );
      // Unread cells rule nothing out: such a set stays a candidate.
      if (walked.holds || (walked.untold && !walked.broken)) {
        best = Math.max(best ?? 0, walked.tight);
        exact &&= walked.exact;
      }
    }
    if (tried.length < MAX_BREAK_SETS) tried.push({ amount, balance });
    if (best !== null) found.push({ set: { amount, balance }, tight: best, exact, order: found.length });
    return true;
  };
  const tryAmount = (amount: AmountColumns) => {
    amounts.push(amount);
    const columns = columnsOfAmount(amount);
    for (const { column: balance } of balances) {
      if (!columns.includes(balance) && !tryBalance(amount, balance)) return;
    }
  };
  for (const figure of singles) tryAmount(figure.column);
  // A pair: both columns move money. A row that moves it in both does not drop the pair where neither column alone keeps
  // the chain; where one does, only the rows no link checks count (below). Columns that always move together (an amount
  // and its value in another currency) are no pair.
  // An unread cell may be money: a column of zeros and unread cells may be one side of a pair.
  const moving = usable.filter((f) => f.unread.includes(true) || f.values.some((v) => v && !v.isZero()));
  const moves = (figure: Figure, row: number) => !!figure.values[row] && !figure.values[row].isZero();
  // A side of zeros only moves no money, yet its rows are operations of the pair and none of the other column alone:
  // the pair is offered when the two never fill one row.
  const filled = (figure: Figure, row: number) => figure.unread[row]! || !!figure.values[row];
  zeroPairs: for (const zeros of usable.filter((f) => !moving.includes(f) && f.values.some(Boolean))) {
    for (const other of moving) {
      // The look at the rows of a pair is work, whether or not the pair is offered.
      if (!spend()) break zeroPairs;
      budget.rows -= table.data.length;
      if (zeros.values.some((_, row) => filled(zeros, row) && filled(other, row))) continue;
      const [out, into] = [other.column, zeros.column].sort((a, b) => a - b);
      tryAmount({ out: out!, in: into! });
    }
  }
  // Only a chain of single rows tells that the column alone is enough.
  const holding = new Set(
    found.flatMap(({ set, exact }) =>
      exact ? [`${columnsOfAmount(set.amount).join()}:${set.balance}`] : [],
    ),
  );
  pairs: for (const [i, first] of moving.entries()) {
    for (const second of moving.slice(i + 1)) {
      if (!spend()) break pairs;
      budget.rows -= table.data.length;
      const pair = { out: first.column, in: second.column };
      const rows = [...first.values.keys()];
      if (!rows.some((row) => moves(first, row) && moves(second, row))) {
        tryAmount(pair);
        continue;
      }
      if (rows.every((row) => moves(first, row) === moves(second, row))) continue;
      // With no third column to be a balance, a pair whose rows mostly fill one side only is offered all the same:
      // such a row of both is asked about, and no fee or second currency fills each column alone.
      const alone = (own: Figure, other: Figure) =>
        rows.filter((row) => moves(own, row) && !moves(other, row));
      const [onlyFirst, onlySecond] = [alone(first, second).length, alone(second, first).length];
      const both = rows.filter((row) => moves(first, row) && moves(second, row)).length;
      if (balances.every(({ column }) => column === pair.out || column === pair.in)) {
        if (onlyFirst > 0 && onlySecond > 0 && onlyFirst + onlySecond > both) tryAmount(pair);
        continue;
      }
      const before = found.length;
      for (const { column: balance } of balances) {
        if (balance === first.column || balance === second.column) continue;
        if (holding.has(`${first.column}:${balance}`) || holding.has(`${second.column}:${balance}`)) continue;
        if (!tryBalance(pair, balance)) break pairs;
      }
      if (found.length > before) amounts.push(pair);
    }
  }
  // Where no set holds, two columns whose headers name opposite sides are one answer too, though a column of figures
  // beside them made them a case of the balance (ENG-06 FR 1, FR 11): offered, never proven.
  if (found.length === 0) {
    const sided = moving.filter((figure) => sideOfHeader(table.headers[figure.column] ?? "") !== null);
    for (const [i, first] of sided.entries()) {
      for (const second of sided.slice(i + 1)) {
        const pair = { out: first.column, in: second.column };
        if (sideOfHeader(table.headers[first.column]!) === sideOfHeader(table.headers[second.column]!))
          continue;
        if (amounts.some((one) => isPair(one, pair))) continue;
        const rows = [...first.values.keys()];
        const both = rows.filter((row) => moves(first, row) && moves(second, row)).length;
        const onlyFirst = rows.filter((row) => moves(first, row) && !moves(second, row)).length;
        const onlySecond = rows.filter((row) => moves(second, row) && !moves(first, row)).length;
        if (onlyFirst > 0 && onlySecond > 0 && onlyFirst + onlySecond > both) amounts.push(pair);
      }
    }
  }
  // Money beside the amount only in rows no link checks (before the first printed balance, after the last one): the chain
  // of the amount alone holds without telling of it, so the pair is its rival.
  // Past the bound of full reads nothing is proven, so a rival has nothing to stop.
  const paired = new Set<string>();
  const alone = exhausted || found.length > MAX_VERIFIED_SETS ? [] : [...found];
  const movers =
    alone.length === 0
      ? []
      : moving.map((figure) => ({
          figure,
          rows: [...figure.values.keys()].filter((row) => moves(figure, row)),
        }));
  rivals: for (const { set } of alone) {
    if (typeof set.amount !== "number") continue;
    const own = set.amount;
    const unchecked = uncheckedRows(scaled.get(set.balance!)!, partsOf(table, set.balance!));
    for (const { figure: other, rows } of movers) {
      if (other.column === own || other.column === set.balance) continue;
      if (rows.some((row) => !unchecked(row))) continue;
      // Without a row of both the pair is tried above.
      if (!rows.some((row) => moves(table.figures.get(own)!, row))) continue;
      const pair = { out: Math.min(own, other.column), in: Math.max(own, other.column) };
      const key = `${pair.out}:${pair.in}`;
      if (paired.has(`${key}:${set.balance}`)) continue;
      if (found.some((f) => isPair(f.set.amount, pair) && f.set.balance === set.balance)) continue;
      if (!paired.has(key) && !found.some(({ set }) => isPair(set.amount, pair))) amounts.push(pair);
      paired.add(key).add(`${key}:${set.balance}`);
      if (!tryBalance(pair, set.balance!)) break rivals;
    }
  }
  found.sort((a, b) => b.tight - a.tight || a.order - b.order);
  if (found.length > MAX_VERIFIED_SETS) exhausted = true;
  if (shared) {
    shared.walked -= allowed - budget.rows;
    if (allowed < own && budget.rows <= 0) shared.cut = exhausted = true;
  }
  return {
    amounts,
    balances: balances.map((figure) => figure.column),
    survivors: found.map(({ set }) => set),
    // With sets left unseen nothing says that the file does not add up.
    ...((found.length === 0 && !exhausted && breakOf(table, scaled, tried)) || {
      broken: null,
      difference: null,
    }),
    checked,
    exhausted,
  };
}

/**
 * The other columns named as a balance that the amounts of this set do not move (ENG-06 FR 3): most of their links must
 * be checked and hold, else the file may count another money whose amounts were not found. A balance that is not read,
 * or printed once, has no checked link. Header words here only stop a proof, never give one. One cheap walk each way per
 * such column: at most columns × rows.
 */
export function strangeBalances(table: Table, set: RoleSet): readonly ColumnIndex[] {
  if (set.balance === null) return [];
  const own = columnsOfAmount(set.amount);
  const taken = new Set([...own, set.balance].map((column) => table.figures.get(column)!.sameAs));
  const others = [...table.figures.values()].flatMap((figure) => {
    if (!figure.hint.balance || taken.has(figure.sameAs)) return [];
    const printed = figure.values.filter((value, row) => value !== null || figure.unread[row]).length;
    const read = new Set(figure.values.flatMap((value) => (value ? [value.toString()] : [])));
    // The same figure on every row moved with no money. On some rows only it may be what rows of none left.
    const constant = printed > 1 && read.size === 1 && figure.values.every((value) => value !== null);
    return printed === 0 || constant ? [] : [{ figure, printed }];
  });
  const unreadTexts = table.unreadColumns.flatMap((c) => (c.balance ? [c.column] : []));
  if (others.length === 0) return unreadTexts;
  const budget = newBudget();
  const scaled = scaledColumns(table);
  const amounts = own.map((column) => scaled.get(column)!);
  const unread = own.map((column) => table.figures.get(column)!.unread);
  const unexplained = others.filter(({ figure, printed }) => {
    const balance = scaled.get(figure.column)!;
    return ![false, true].some((reverse) => {
      const walked = walk(
        table,
        amounts,
        unread,
        balance,
        figure.unread,
        reverse,
        true,
        budget,
        feesBeside(table, scaled, own),
        null,
      );
      // A link with an unread cell is not checked and so counts against; so does one of several rows, which may hold only
      // because their signs are free.
      return walked.tight * 2 > printed - 1;
    });
  });
  return [...unreadTexts, ...unexplained.map(({ figure }) => figure.column)];
}

/** Rows no link checks: up to the first printed balance and from the last one, of each part by itself. */
function uncheckedRows(
  balances: readonly (unknown | null)[],
  parts: readonly string[] | null,
): (row: number) => boolean {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  balances.forEach((value, row) => {
    if (value === null) return;
    const part = parts?.[row] ?? "";
    if (!first.has(part)) first.set(part, row);
    last.set(part, row);
  });
  return (row) => {
    const part = parts?.[row] ?? "";
    return row <= (first.get(part) ?? -1) || row >= (last.get(part) ?? -1);
  };
}

/**
 * Columns beside this set that may move money in rows no link of its chain checks (up to the first printed balance,
 * from the last one): a fee or another side there is not told by the chain. A figure column counts when it moves only
 * there, in a row the amount moves too, when it moves there in a row the amount does not, or has a cell there that is
 * not read; so does a text that looks like money.
 */
export function uncheckedMoney(table: Table, set: RoleSet): readonly ColumnIndex[] {
  if (set.balance === null) return [];
  const own = columnsOfAmount(set.amount).map((column) => table.figures.get(column)!);
  const balance = table.figures.get(set.balance)!;
  // Only a balance that is read makes a link.
  const unchecked = uncheckedRows(balance.values, partsOf(table, set.balance));
  const moves = ({ values, unread }: Figure, row: number) =>
    unread[row]! || (!!values[row] && !values[row].isZero());
  const taken = new Set([...own, balance].map((figure) => figure.sameAs));
  const figures = [...table.figures.values()].filter((figure) => {
    if (figure.excluded || figure.hint.namedBalance || taken.has(figure.sameAs)) return false;
    if (figure.unread.some((unread, row) => unread && unchecked(row))) return true;
    const rows = [...balance.values.keys()].filter((row) => moves(figure, row));
    const beside = (row: number) => own.some((amount) => moves(amount, row));
    // Money in a row this set reads as none: no link tells which of the two is right.
    if (rows.some((row) => unchecked(row) && !beside(row))) return true;
    return rows.every(unchecked) && rows.some(beside);
  });
  const texts = table.unreadColumns.filter(
    (column) => !column.balance && column.filled.some((filled, row) => filled && unchecked(row)),
  );
  return [...figures, ...texts].map((figure) => figure.column);
}

/**
 * Where the chain of the likeliest of these sets breaks. A set counts as a chain when its balance column is named so, or
 * when most of its links hold: two columns of unrelated figures are no statement that does not add up.
 */
export function breakOf(
  table: Table,
  scaled: ReadonlyMap<number, Scaled>,
  sets: readonly RoleSet[],
): { readonly broken: Broken; readonly difference: string; readonly breakColumn: number } | null {
  let best: { held: number; broken: Broken; off: bigint; column: number } | null = null;
  const budget = newBudget();
  for (const { amount, balance } of sets) {
    if (balance === null) continue;
    if (budget.rows <= 0 || budget.additions <= 0) return null;
    const own = columnsOfAmount(amount);
    // A cell left unread for its open notation breaks no chain.
    if ([...own, balance].some((column) => table.figures.get(column)!.number.rule.basis === "open")) continue;
    for (const reverse of [false, true]) {
      const walked = walk(
        table,
        own.map((column) => scaled.get(column)!),
        own.map((column) => table.figures.get(column)!.unread),
        scaled.get(balance)!,
        table.figures.get(balance)!.unread,
        reverse,
        true,
        budget,
        feesBeside(table, scaled, own),
        partsOf(table, balance),
      );
      const named = table.figures.get(balance)!.hint.balance;
      const chain = named || (walked.held >= 3 && walked.held * 2 > walked.links);
      if (chain && walked.broken && walked.held > (best?.held ?? -1)) {
        best = { held: walked.held, broken: walked.broken, off: walked.off, column: balance };
      }
    }
  }
  // Past the bound a link is only taken to fit: a place found so may be a wrong one, so none is named.
  if (budget.rows <= 0 || budget.additions <= 0 || !best) return null;
  let places = 0;
  for (const { values } of table.figures.values()) {
    for (const value of values) if (value) places = Math.max(places, value.decimalPlaces());
  }
  const difference = new Decimal(best.off.toString()).dividedBy(new Decimal("10").pow(places)).toFixed();
  return { broken: best.broken, difference, breakColumn: best.column };
}
