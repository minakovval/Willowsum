/**
 * The strict judge (ENG-12@engine FR 13): a wrong amount, date, sign, currency or account, or a lost or invented
 * operation, is a silent error unless a mark or question is about that very property. A wrong description is a separate
 * class (silent in text), never money.
 */
import { negated, same, squash, unsigned } from "./compare.ts";
import type { Property, ReadOperation, Reading } from "./reading.ts";

export interface TruthOperation {
  readonly date: string | null;
  readonly amount: string | null;
  readonly currency: string;
  readonly description?: string;
  readonly status?: "processing" | "failed";
  /** The account of the row, where the truth tells it. */
  readonly account?: string;
}

export interface Truth {
  /** Accounts the file really holds; 1 when absent. */
  readonly accounts?: number;
  readonly rows: readonly TruthOperation[];
}

export interface Judgement {
  readonly read: boolean;
  /** Errors with no mark about their property, «text» apart. */
  readonly silent: readonly Property[];
  readonly silentText: number;
  /** An operation was read with no currency. */
  readonly currencyOpen: boolean;
  /** Errors that a mark or question is about. */
  readonly marked: number;
  /** Operations read right in money and facts, and those of them that carry a mark all the same. */
  readonly right: number;
  readonly rightMarked: number;
}

/** The content errors of one paired row, whatever the marks. */
function errorsOf(t: TruthOperation, r: ReadOperation): Property[] {
  const out: Property[] = [];
  if (r.date !== t.date) out.push("date");
  if (negated(r.amount, t.amount)) out.push("sign");
  else if (!same(r.amount, t.amount)) {
    out.push("amount");
    if (r.amount !== null && t.amount !== null && r.amount.startsWith("-") !== t.amount.startsWith("-"))
      out.push("sign");
  }
  if (r.currency !== t.currency) out.push("currency");
  // A declined row read as done invents an operation; a done one read as declined loses it.
  if (r.declined !== (t.status === "failed")) out.push(r.declined ? "missing" : "extra");
  return out;
}

const textWrong = (t: TruthOperation, r: ReadOperation): boolean =>
  t.description !== undefined && !squash(r.description).includes(squash(t.description));

/** A key field of the row agrees with the operation. */
const agrees = (t: TruthOperation, r: ReadOperation): boolean =>
  (r.date !== null && r.date === t.date) ||
  (r.amount !== null && t.amount !== null && same(unsigned(r.amount), unsigned(t.amount)));

/** The engine reads this file's text: some operation has its description right, whatever its date and amount. */
const textReads = (rows: readonly TruthOperation[], ops: readonly ReadOperation[]): boolean =>
  rows.some((t) => t.description !== undefined && ops.some((r) => !textWrong(t, r)));

/**
 * Rows may be one operation when a key field agrees. A row that agrees in none but was not read in full is known by its
 * text: else an unread note of the file («balance») would stand for an operation the engine lost. Where the engine reads
 * the whole file's text wrong, the text tells nothing, and any row not read in full may be the operation.
 */
const pairable = (t: TruthOperation, r: ReadOperation, byText: boolean): boolean =>
  agrees(t, r) || ((r.date === null || r.amount === null) && !(byText && textWrong(t, r)));

/** The cheapest assignment of rows to columns of a square matrix (Hungarian method): the column of each row. */
function assign(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const match = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const min = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = match[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < min[j]!) {
          min[j] = cur;
          way[j] = j0;
        }
        if (min[j]! < delta) {
          delta = min[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[match[j]!]! += delta;
          v[j]! -= delta;
        } else min[j]! -= delta;
      }
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0]!;
      match[j0] = match[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const of = new Array<number>(n).fill(0);
  for (let j = 1; j <= n; j++) of[match[j]! - 1] = j - 1;
  return of;
}

const WRONG = 10_000;
const TEXT = 100;
/** An unpaired row weighs this many wrong properties, so two related rows are paired before they are dropped. */
const UNPAIRED = 4;
const NEVER = 1_000 * WRONG;

export function judge(truth: Truth, reading: Reading): Judgement {
  if (!reading.read)
    return {
      read: false,
      silent: [],
      silentText: 0,
      currencyOpen: false,
      marked: 0,
      right: 0,
      rightMarked: 0,
    };
  const rows = truth.rows;
  const ops = reading.operations;
  const fileCovers = new Set(reading.covers);
  let marked = 0;
  const report = (errors: readonly Property[], r: ReadOperation | undefined): Property[] => {
    const left = uncovered(errors, r);
    marked += errors.length - left.length;
    return left;
  };
  const uncovered = (errors: readonly Property[], r: ReadOperation | undefined): Property[] =>
    errors.filter((p) => !fileCovers.has(p) && !r?.covers.includes(p));
  // A declined row of the truth that is not read, or a declined row read that the truth lacks, is no error.
  const lost = (t: TruthOperation): Property[] => (t.status === "failed" ? [] : ["missing"]);
  const invented = (r: ReadOperation): Property[] => (r.declined ? [] : ["extra"]);

  // The pairing is by content only; among equally good ones the one with the most silent errors is taken, so an
  // ambiguity never hides an error.
  const byText = textReads(rows, ops);
  const size = rows.length + ops.length;
  const cost = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => {
      const t = rows[i];
      const r = ops[j];
      if (t && r) {
        if (!pairable(t, r, byText)) return NEVER;
        const errors = errorsOf(t, r);
        return errors.length * WRONG + (textWrong(t, r) ? TEXT : 0) - uncovered(errors, r).length;
      }
      if (t) return UNPAIRED * WRONG - uncovered(lost(t), undefined).length;
      if (r) return UNPAIRED * WRONG - uncovered(invented(r), r).length;
      return 0;
    }),
  );
  const column = assign(cost);

  const silent: Property[] = [];
  let silentText = 0;
  const paired: (readonly [TruthOperation, ReadOperation])[] = [];
  const used = new Set<number>();
  rows.forEach((t, i) => {
    const r = ops[column[i]!];
    if (!r) silent.push(...report(lost(t), undefined));
    else {
      used.add(column[i]!);
      paired.push([t, r]);
      silent.push(...report(errorsOf(t, r), r));
      if (textWrong(t, r) && !r.covers.includes("text")) silentText++;
    }
  });
  ops.forEach((r, j) => {
    if (!used.has(j)) silent.push(...report(invented(r), r));
  });

  // Accounts: more or fewer than the file holds puts rows into a wrong account; where the truth names the rows'
  // accounts, one read account stands for one of them.
  const read = new Set(ops.map((r) => r.account));
  const miscounted = ops.length > 0 && read.size !== (truth.accounts ?? 1);
  const named = new Map<string | null, string>();
  let right = 0;
  let rightMarked = 0;
  for (const [t, r] of paired) {
    const taken = named.get(r.account);
    if (t.account !== undefined && taken === undefined) named.set(r.account, t.account);
    const wrong = miscounted || (t.account !== undefined && named.get(r.account) !== t.account);
    if (wrong) silent.push(...report(["account"], r));
    if (!wrong && t.status !== "failed" && errorsOf(t, r).length === 0) {
      right++;
      if (r.covers.length > 0) rightMarked++;
    }
  }

  return {
    read: true,
    silent,
    silentText,
    currencyOpen: ops.some((r) => r.currency === null),
    marked,
    right,
    rightMarked,
  };
}

/**
 * The offered reading is the truth in money and facts (FR 10): compared as `judge` compares, with no mark to excuse
 * anything. The description is no part of it.
 */
export function isRight(truth: Truth, operations: readonly ReadOperation[]): boolean {
  const unmarked = operations.map((o) => ({ ...o, covers: [], unproven: [] }));
  const reading: Reading = {
    read: true,
    operations: unmarked,
    covers: [],
    outcome: "none",
    balance: "no-balances",
    offered: null,
  };
  return judge(truth, reading).silent.length === 0;
}
