// Which reading of one file to take, or a question (ENG-02 FR 2). The order of the readings only orders: between other
// operations only a proof decides, an equality of the file's own numbers. Time is linear in the operations.
import { Decimal } from "@willowsum/domain-kernel";

import type { TableLayout } from "../layout.ts";
import type { LedgerRecord, RecordLedger } from "../ledger.ts";
import type { SplitRecord } from "./records.ts";

export interface ReadingOperation {
  /** The file line its record starts on. */
  readonly line: number;
  readonly date: string | null;
  readonly amount: Decimal;
  readonly description: string;
  readonly pending: boolean;
}

export interface Reading {
  readonly operations: readonly ReadingOperation[];
  /** Equalities of the file's numbers cover every operation, or an empty period, and nothing is left unread. */
  readonly proven: boolean;
  /** Lines of operations the proof takes on trust: the oldest running balance has nothing printed before it. */
  readonly unchecked?: readonly number[];
}

export type ReadingChoice =
  | {
      readonly kind: "decided";
      /** Index of the reading given. */
      readonly reading: number;
      readonly reason: "only-one" | "only-one-with-operations" | "same-operations" | "proven";
    }
  | {
      readonly kind: "open";
      /** One reading of each distinct set of operations, in the order given: a proven one, else the best-placed. */
      readonly variants: readonly number[];
      /** The first line where the variants differ, and what each of them reads there. */
      readonly example: { readonly line: number; readonly reads: readonly (ReadingOperation | null)[] };
    }
  /** No reading has an operation; `provenEmpty`: balances prove that the period has none. */
  | { readonly kind: "none"; readonly provenEmpty: boolean };

/** What makes two operations the same; `toString` drops the scale, so 1.50 is 1.5. */
const keyOf = ({ line, date, amount, pending, description }: ReadingOperation): string =>
  JSON.stringify([line, date, amount.toString(), pending, description]);

/** A multiset of operations: equal ones are counted, their order does not matter. */
function countsOf(operations: readonly ReadingOperation[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const operation of operations) {
    const key = keyOf(operation);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const sameCounts = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean => {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
};

/** The first line where the variants, all distinct, do not read the same. */
function exampleOf(variants: readonly Reading[]) {
  const lines = variants.map(({ operations }) => {
    const byLine = new Map<number, ReadingOperation[]>();
    for (const operation of operations) {
      const there = byLine.get(operation.line);
      if (there) there.push(operation);
      else byLine.set(operation.line, [operation]);
    }
    return byLine;
  });
  const differs = (line: number) => {
    const first = countsOf(lines[0]!.get(line) ?? []);
    return lines.some((other) => !sameCounts(first, countsOf(other.get(line) ?? [])));
  };
  const seen = new Set<number>();
  let found = Infinity;
  for (const byLine of lines) {
    for (const line of byLine.keys()) {
      if (line >= found || seen.has(line)) continue;
      seen.add(line);
      if (differs(line)) found = line;
    }
  }
  return { line: found, reads: lines.map((byLine) => byLine.get(found)?.[0] ?? null) };
}

/** Whether another reading differs from the proven one only where its proof checked nothing. */
function differsOnlyUnchecked(proven: Reading, others: readonly Reading[]): boolean {
  const unchecked = new Set(proven.unchecked);
  if (unchecked.size === 0) return false;
  // Figures only: other words elsewhere must not let a different oldest row pass without a question.
  const checked = ({ operations }: Reading) =>
    countsOf(
      operations
        .filter(({ line }) => !unchecked.has(line))
        .map((operation) => ({ ...operation, description: "" })),
    );
  const own = checked(proven);
  return others.some((other) => sameCounts(own, checked(other)));
}

/** `readings` of one file, best first. A reading without operations counts beside others only when that is proven. */
export function chooseReading(readings: readonly Reading[]): ReadingChoice {
  if (readings.every(({ operations }) => operations.length === 0)) {
    return { kind: "none", provenEmpty: readings.some(({ proven }) => proven) };
  }
  const variants: { index: number; counts: Map<string, number>; proven: boolean }[] = [];
  let counted = 0;
  readings.forEach(({ operations, proven }, index) => {
    if (operations.length === 0 && !proven) return;
    counted++;
    const counts = countsOf(operations);
    const known = variants.find((variant) => sameCounts(variant.counts, counts));
    if (!known) variants.push({ index, counts, proven });
    // A proof of one reading proves the operations, so also those of its equals; the proven one, which left nothing
    // unread, then stands for them all.
    else if (proven && !known.proven) Object.assign(known, { index, proven });
  });
  if (variants.length === 1) {
    const reason =
      readings.length === 1 ? "only-one" : counted === 1 ? "only-one-with-operations" : "same-operations";
    return { kind: "decided", reading: variants[0]!.index, reason };
  }
  const proven = variants.filter((variant) => variant.proven);
  const others = variants.filter((variant) => !variant.proven).map(({ index }) => readings[index]!);
  if (proven.length === 1 && !differsOnlyUnchecked(readings[proven[0]!.index]!, others)) {
    return { kind: "decided", reading: proven[0]!.index, reason: "proven" };
  }
  return {
    kind: "open",
    variants: variants.map(({ index }) => index),
    example: exampleOf(variants.map(({ index }) => readings[index]!)),
  };
}

const ZERO = new Decimal("0");

/** A record that prints a balance: a balance record, or an operation with its running balance. */
interface Checkpoint {
  readonly value: Decimal | null;
  /** Position among the operations of the table: of this one, or of the next for a balance record. */
  readonly at: number;
  readonly isOperation: boolean;
}

/**
 * Balances that hold: between each two printed ones, newer = older + the operations between, the file running one way
 * throughout. A zero amount shows nothing, so two others are needed. False when they fit neither way: whatever a total
 * says, the amounts are then not proven.
 */
function coverByBalances(
  operations: readonly LedgerRecord[],
  checkpoints: readonly Checkpoint[],
  covered: Set<number>,
  /** Takes the oldest operation where its own running balance is all that stands for it. */
  assumed: Set<number>,
): boolean {
  if (checkpoints.length < 2 || checkpoints.some(({ value }) => value === null)) return true;
  let fits = false;
  for (const newestFirst of [false, true]) {
    const between: number[] = [];
    let holds = true;
    for (let k = 1; holds && k < checkpoints.length; k++) {
      const [before, after] = [checkpoints[k - 1]!, checkpoints[k]!];
      // An operation's balance includes its amount: the newer end of the step brings it.
      const from = before.at + (!newestFirst && before.isOperation ? 1 : 0);
      const to = after.at + (!newestFirst && after.isOperation ? 1 : 0);
      let sum = ZERO;
      for (let at = from; at < to; at++) {
        sum = sum.plus(operations[at]!.amount!);
        between.push(at);
      }
      const [older, newer] = newestFirst ? [after, before] : [before, after];
      holds = older.value!.plus(sum).equals(newer.value!);
    }
    fits ||= holds;
    if (!holds || between.filter((at) => !operations[at]!.amount!.isZero()).length < 2) continue;
    for (const at of between) covered.add(operations[at]!.index);
    // The oldest running balance stands for its own row: nothing is printed before it.
    const oldest = checkpoints[newestFirst ? checkpoints.length - 1 : 0]!;
    if (oldest.isOperation) {
      const { index } = operations[oldest.at]!;
      if (!covered.has(index)) assumed.add(index);
      covered.add(index);
    }
    return true;
  }
  return fits;
}

/** The operations since the previous total: all of them, or one direction. */
const emptyPart = () => ({ sum: ZERO, count: 0, uncovered: [] as number[] });
const emptySegment = () => ({ all: emptyPart(), in: emptyPart(), out: emptyPart() });

function addTo(segment: ReturnType<typeof emptySegment>, { index, amount }: LedgerRecord): void {
  if (amount!.isZero()) return;
  for (const part of [segment.all, amount!.isNegative() ? segment.out : segment.in]) {
    part.sum = part.sum.plus(amount!);
    part.count++;
    part.uncovered.push(index);
  }
}

/** A total covers what it sums: at least two operations. Each is marked once, so many totals stay linear. */
function coverByTotal(total: Decimal, segment: ReturnType<typeof emptySegment>, covered: Set<number>): void {
  for (const part of [segment.all, segment.in, segment.out]) {
    // The total of the outgoing direction is often printed without its sign.
    const equal = total.equals(part.sum) || (part === segment.out && total.equals(part.sum.negated()));
    if (part.count < 2 || !equal) continue;
    for (const index of part.uncovered) covered.add(index);
    part.uncovered = [];
  }
}

/** Every operation of one table that an equality of its figures reaches; false when its balances do not fit. */
function coverTable(records: readonly LedgerRecord[], covered: Set<number>, assumed: Set<number>): boolean {
  const operations: LedgerRecord[] = [];
  const checkpoints: Checkpoint[] = [];
  let segment = emptySegment();
  let closed = false;
  for (const record of records) {
    if (record.class === "operation") {
      if (closed) segment = emptySegment();
      closed = false;
      if (record.balance !== null) {
        checkpoints.push({ value: record.balance, at: operations.length, isOperation: true });
      }
      operations.push(record);
      addTo(segment, record);
    } else if (record.class === "balance") {
      const value = record.balance ?? record.amount;
      checkpoints.push({ value, at: operations.length, isOperation: false });
    } else if (record.class === "total" && record.amount !== null) {
      coverByTotal(record.amount, segment, covered);
      closed = true;
    }
  }
  return coverByBalances(operations, checkpoints, covered, assumed);
}

/** Records left unread, failed checks and open choices leave a reading unproven: nothing is dropped to make sums fit. */
function isProven(ledger: RecordLedger, tables: readonly TableLayout[], assumed: Set<number>): boolean {
  const { counts, failedChecks, openChoices, balances } = ledger;
  if (counts.unrecognised > 0 || failedChecks.length > 0 || openChoices.length > 0) return false;
  if (counts.operation === 0) {
    const first = balances[0]?.value;
    return (
      ledger.noOperations && balances.length > 1 && !!first && balances.every((b) => b.value?.equals(first))
    );
  }
  const covered = new Set<number>();
  let from = 0;
  let fits = true;
  tables.forEach((table, k) => {
    const to = k === tables.length - 1 ? ledger.records.length : table.lastRecord + 1;
    fits = coverTable(ledger.records.slice(from, to), covered, assumed) && fits;
    from = to;
  });
  return fits && covered.size === counts.operation;
}

/** The reading of one split candidate: `tables` and `ledger` are those built from its `records`. */
export function readingOf(
  records: readonly SplitRecord[],
  tables: TableLayout | readonly TableLayout[],
  ledger: RecordLedger,
): Reading {
  const layouts: readonly TableLayout[] = [tables].flat();
  const texts = new Map<number, string[]>();
  let table = 0;
  for (const { index, class: kind, continuationOf } of ledger.records) {
    if (kind !== "operation" && kind !== "continuation") continue;
    while (table < layouts.length - 1 && index > layouts[table]!.lastRecord) table++;
    const of = continuationOf ?? index;
    let parts = texts.get(of);
    if (!parts) texts.set(of, (parts = []));
    for (const column of layouts[table]!.descriptionColumns) {
      const text = (records[index]!.cells[column] ?? "").trim();
      if (text !== "") parts.push(text);
    }
  }
  const operations: ReadingOperation[] = [];
  for (const record of ledger.records) {
    if (record.class !== "operation") continue;
    operations.push({
      line: records[record.index]!.line,
      date: record.date,
      amount: record.amount!,
      description: texts.get(record.index)!.join(" "),
      pending: record.marks.includes("pending"),
    });
  }
  const assumed = new Set<number>();
  const proven = isProven(ledger, layouts, assumed);
  return { operations, proven, unchecked: [...assumed].map((index) => records[index]!.line) };
}
