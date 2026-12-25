// Which records of one table print a balance or a total (ENG-02 FR 6, FR 11). Amounts are exact decimals. One pass each
// way with running sums, so the time grows with the number of records, not with its square.
import { Decimal } from "@willowsum/domain-kernel";

import { stripInvisible } from "../text/clean.ts";
import { BALANCE_PHRASES, TOTAL_PHRASES, TOTAL_QUALIFIERS } from "./figure-words.ts";

const wordsOf = (text: string): string[] =>
  stripInvisible(text)
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "");

const phrase = (text: string): string => wordsOf(text).join(" ");
const BALANCES = new Set(BALANCE_PHRASES.map(phrase));
const TOTALS = new Set(TOTAL_PHRASES.map(phrase));
const QUALIFIERS = new Set(TOTAL_QUALIFIERS.map(phrase));
const LONGEST = Math.max(...[...TOTALS, ...QUALIFIERS].map((entry) => entry.split(" ").length));
const YEAR = /^(?:19|20)\d\d$/;

/**
 * `balance` and `total`: the whole description is the word-mark (a total may add names of a direction, a currency or a
 * period). `mentions-total`: a total word beside other text.
 */
export type Wording = "balance" | "total" | "mentions-total" | "other";

export function wordingOf(description: string): Wording {
  const words = wordsOf(description);
  // A longer text is no phrase of the list: not joining it keeps the work small.
  if (words.length <= 8 && BALANCES.has(words.join(" "))) return "balance";
  let total = false;
  let pure = true;
  for (let at = 0; at < words.length;) {
    let taken = 0;
    for (let size = Math.min(LONGEST, words.length - at); size > 0 && taken === 0; size--) {
      const seen = words.slice(at, at + size).join(" ");
      if (TOTALS.has(seen)) total = true;
      if (TOTALS.has(seen) || QUALIFIERS.has(seen) || YEAR.test(seen)) taken = size;
    }
    if (taken === 0) pure = false;
    if (total && !pure) break;
    at += taken || 1;
  }
  if (!total) return "other";
  return pure ? "total" : "mentions-total";
}

/** One data record of a table, as the totals see it. */
export interface FigureRecord {
  readonly index: number;
  readonly wording: Wording;
  /** The caller already knows what it is; it wins over any finding. */
  readonly known: "balance" | "total" | null;
  /** Every cell that matters was read; otherwise the figures are not trusted. */
  readonly sound: boolean;
  readonly amount: Decimal | null;
  readonly balance: Decimal | null;
  readonly dated: boolean;
  readonly pending: boolean;
}

export type Finding =
  | "balance"
  | "balance-two-values"
  /** The sum of at least two records. */
  | "total"
  /** A total without a word, proven by the printed balance. */
  | "total-by-balance"
  | "total-does-not-match"
  /** The person says which it is. */
  | "total-or-operation";

export interface Figures {
  readonly findings: ReadonlyMap<number, Finding>;
  /** Operations whose amount is a sum of records above (FR 6). */
  readonly sumLike: ReadonlySet<number>;
  /** First and last record that fit as balances of those between (FR 11). */
  readonly carryLike: ReadonlySet<number>;
}

const ZERO = new Decimal("0");

interface Sum {
  sum: Decimal;
  count: number;
}

/** The records since the previous total: all of them and each direction. */
const emptySegment = () => ({
  all: { sum: ZERO, count: 0 } as Sum,
  in: { sum: ZERO, count: 0 } as Sum,
  out: { sum: ZERO, count: 0 } as Sum,
});

const put = (into: Sum, amount: Decimal): void => {
  into.sum = into.sum.plus(amount);
  into.count++;
};

/** How many records the sum that equals the total has: the most of those that do, 0 when none does. */
function matched(total: Decimal, segment: ReturnType<typeof emptySegment>): number {
  const { all, out } = segment;
  let most = 0;
  for (const part of [all, segment.in, out]) {
    // The total of the outgoing direction is often printed without its sign.
    const equal = total.equals(part.sum) || (part === out && total.equals(part.sum.negated()));
    if (equal && part.count > most) most = part.count;
  }
  return most;
}

const printedBalance = (record: FigureRecord): Decimal | null => {
  if (record.known === "balance" || record.wording === "balance") return record.balance ?? record.amount;
  return record.known === "total" || record.wording === "total" ? null : record.balance;
};

const countsInSums = (record: FigureRecord): boolean =>
  record.known === null &&
  record.wording !== "balance" &&
  record.wording !== "total" &&
  record.amount !== null;

/** For each record, the next printed balance below it and the sum of the amounts up to and including that record. */
function balancesBelow(records: readonly FigureRecord[]) {
  const below = new Array<{ balance: Decimal; sum: Decimal } | null>(records.length);
  let next: { balance: Decimal; sum: Decimal } | null = null;
  for (let at = records.length - 1; at >= 0; at--) {
    below[at] = next;
    const record = records[at]!;
    const amount = countsInSums(record) ? record.amount! : ZERO;
    const balance = printedBalance(record);
    if (!record.sound) next = null;
    else if (balance !== null) next = { balance, sum: amount };
    else if (next !== null) next = { balance: next.balance, sum: next.sum.plus(amount) };
  }
  return below;
}

/** FR 11: first + the records between = last, with at least two between and no word on either. */
function carryLikeOf(records: readonly FigureRecord[], findings: ReadonlyMap<number, Finding>) {
  const figures = records.filter((record) => record.amount !== null || !record.sound);
  const first = figures[0];
  const last = figures.at(-1);
  const none = new Set<number>();
  if (!first?.amount || !last?.amount) return none;
  const worded = (record: FigureRecord) =>
    record.known !== null || record.wording === "balance" || record.wording === "total";
  if (worded(first) || worded(last) || findings.has(last.index)) return none;
  let sum = first.amount;
  let between = 0;
  for (let at = 1; at < figures.length - 1; at++) {
    const record = figures[at]!;
    if (!countsInSums(record) || findings.has(record.index)) continue;
    sum = sum.plus(record.amount!);
    between++;
  }
  return between >= 2 && sum.equals(last.amount) ? new Set([first.index, last.index]) : none;
}

/** The findings of one table; `records` are its data records in file order. */
export function findFigures(records: readonly FigureRecord[], hasBalanceColumn: boolean): Figures {
  const findings = new Map<number, Finding>();
  const sumLike = new Set<number>();
  const below = balancesBelow(records);
  let lastOperation = -1;
  records.forEach((record, at) => {
    const operation = record.known === null && record.wording !== "balance" && record.wording !== "total";
    if (operation && (record.amount !== null || !record.sound)) lastOperation = at;
  });

  let segment = emptySegment();
  let closed = false;
  // Every running sum of the table so far: a run of records that ends here is the difference of two of them.
  const sums = new Set<string>();
  let running = ZERO;
  // The balance expected here, from the last printed one; `proven` once the file has shown that it runs downwards.
  let expected: Decimal | null = null;
  let proven = false;

  const add = (amount: Decimal) => {
    if (closed) segment = emptySegment();
    closed = false;
    put(segment.all, amount);
    if (!amount.isZero()) put(amount.isNegative() ? segment.out : segment.in, amount);
    sums.add(running.toString());
    running = running.plus(amount);
  };

  records.forEach((record, at) => {
    const { index, wording, amount, balance, sound } = record;
    let finding: Finding | null = null;
    if (record.known === null && sound && wording === "balance") {
      const two = balance !== null && amount !== null && !balance.equals(amount);
      if (two) finding = "balance-two-values";
      else if (balance !== null || amount !== null) finding = "balance";
    } else if (record.known === null && sound && amount !== null) {
      if (wording === "total") {
        const count = matched(amount, segment);
        if (count === 0) finding = "total-does-not-match";
        else if (count === 1) sumLike.add(index);
        else if (record.dated && (lastOperation > at || !hasBalanceColumn)) finding = "total-or-operation";
        else finding = "total";
      } else if (wording === "mentions-total") {
        const isRun =
          sums.has(running.minus(amount).toString()) ||
          (amount.isPositive() && sums.has(running.plus(amount).toString()));
        if (isRun) sumLike.add(index);
      } else if (segment.all.count >= 2 && !closed && amount.equals(segment.all.sum)) {
        const next = below[at];
        const without =
          !amount.isZero() &&
          !record.pending &&
          proven &&
          expected !== null &&
          (balance !== null
            ? balance.equals(expected)
            : next != null && next.balance.equals(expected.plus(next.sum)));
        if (without) finding = "total-by-balance";
        else sumLike.add(index);
      }
    }
    if (finding !== null) findings.set(index, finding);

    const isBalance = record.known === "balance" || finding === "balance";
    // A «Total» that matches one record only is an operation, so it counts in the sums after it.
    const operationAfterAll = wording === "total" && sumLike.has(index);
    const isTotal =
      record.known === "total" ||
      (finding !== null && !isBalance) ||
      (wording === "total" && !operationAfterAll);
    if (isTotal) closed = true;
    else if (!isBalance && (operationAfterAll || countsInSums(record))) add(amount!);

    const printed = printedBalance(record);
    if (!sound) {
      expected = null;
      proven = false;
    } else if (isTotal) return;
    else if (printed !== null) {
      const step = expected !== null && !isBalance && amount !== null ? expected.plus(amount) : null;
      proven = isBalance || (step?.equals(printed) ?? false);
      expected = printed;
    } else if (expected !== null && amount !== null) expected = expected.plus(amount);
  });
  return { findings, sumLike, carryLike: carryLikeOf(records, findings) };
}
