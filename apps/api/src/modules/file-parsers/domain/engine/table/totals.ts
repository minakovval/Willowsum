// Which records of one table print a balance or a total (ENG-02 FR 6, FR 11). Amounts are exact decimals. One pass each
// way with running sums, so the time grows with the number of records, not with its square.
import { Decimal } from "@willowsum/domain-kernel";

import { isCurrencyText } from "../currency/mention.ts";
import { monthOfName } from "../dates/month-names.ts";
import { stripInvisible } from "../text/clean.ts";
import { addedWords, wordHint } from "../words/hints.ts";
import { BALANCE_PHRASES, DOUBTFUL_BALANCES, TOTAL_PHRASES, TOTAL_QUALIFIERS } from "./figure-words.ts";

const wordsOf = (text: string): string[] =>
  stripInvisible(text)
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "");

const phrase = (text: string): string => wordsOf(text).join(" ");
const BALANCES = new Set([...BALANCE_PHRASES, ...addedWords("balance")].map(phrase));
const TOTALS = new Set([...TOTAL_PHRASES, ...addedWords("total")].map(phrase));
const QUALIFIERS = new Set([...TOTAL_QUALIFIERS, ...addedWords("in"), ...addedWords("out")].map(phrase));
const LONGEST = Math.max(...[...TOTALS, ...QUALIFIERS].map((entry) => entry.split(" ").length));
const YEAR = /^(?:19|20)\d\d$/;
const BALANCE_WORDS = new Set([...BALANCES, ...DOUBTFUL_BALANCES]);
const LONGEST_BALANCE = Math.max(...[...BALANCE_WORDS].map((entry) => entry.split(" ").length));
const NUMBER = /^\p{N}+(?:st|nd|rd|th)?$/u;

/** What joins a balance word to its date. */
const DATE_LINKS = new Set("на станом р as of on at from au a al am per vom з за від".split(" "));

/** Longer texts are no date beside a balance word: the work stays small. */
const MAX_WORDS = 24;

/** Where a balance phrase stands in the words, or null. */
function balanceSpan(words: readonly string[]): readonly [number, number] | null {
  for (let at = 0; at < Math.min(words.length, MAX_WORDS); at++) {
    for (let size = Math.min(LONGEST_BALANCE, words.length - at); size > 0; size--) {
      if (BALANCE_WORDS.has(words.slice(at, at + size).join(" "))) return [at, at + size];
    }
  }
  return null;
}

/** A balance word in the description only orders the variants: it proves nothing. */
export const mentionsBalance = (description: string): boolean => balanceSpan(wordsOf(description)) !== null;

/** As `mentionsBalance`, and a plain «Balance», «Available balance», «Залишок» too: a word that only makes us ask. */
export const namesBalance = (text: string): boolean => {
  const words = wordsOf(text);
  return balanceSpan(words) !== null || words.slice(0, MAX_WORDS).some((word) => wordHint(word).balance);
};

/** A balance word and nothing but dates with their links, numbers, months or currencies beside it. */
export function isBalanceWithDate(description: string): boolean {
  const words = wordsOf(description);
  const span = words.length <= MAX_WORDS ? balanceSpan(words) : null;
  if (!span) return false;
  return [...words.slice(0, span[0]), ...words.slice(span[1])].every(
    (word) =>
      DATE_LINKS.has(word) ||
      NUMBER.test(word) ||
      monthOfName(word) !== null ||
      isCurrencyText(word.toUpperCase()),
  );
}

/**
 * `balance` and `total`: the whole description is the word-mark (a total may add names of a direction, a currency or a
 * period). `mentions-total`: a total word beside other text.
 */
export type Wording = "balance" | "maybe-balance" | "total" | "mentions-total" | "other";

export function wordingOf(description: string): Wording {
  const words = wordsOf(description);
  // A longer text is no phrase of the list: not joining it keeps the work small.
  if (words.length <= 8 && BALANCES.has(words.join(" "))) return "balance";
  if (words.length <= 8 && DOUBTFUL_BALANCES.has(words.join(" "))) return "maybe-balance";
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
  readonly known: "balance" | "total" | "operation" | null;
  /** Every cell that matters was read; otherwise the figures are not trusted. */
  readonly sound: boolean;
  readonly amount: Decimal | null;
  readonly balance: Decimal | null;
  readonly dated: boolean;
  readonly pending: boolean;
  /** ENG-06 FR 3: the printed date and time, where the record has one. */
  readonly moment?: string | undefined;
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
  | "balance-or-operation"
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
const emptySum = (): Sum => ({ sum: ZERO, count: 0 });
const emptySegment = () => ({ all: emptySum(), in: emptySum(), out: emptySum() });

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
  (record.known === null || record.known === "operation") &&
  (record.wording === "other" || record.wording === "mentions-total") &&
  record.amount !== null;

/** `own`: the amount of the record that prints the balance. */
type Below = Readonly<Record<"balance" | "sum" | "own", Decimal>>;

/** For each record, the next printed balance below it and the sum of the amounts up to and including that record. */
function balancesBelow(records: readonly FigureRecord[]) {
  const below = new Array<Below | null>(records.length);
  let next: Below | null = null;
  for (let at = records.length - 1; at >= 0; at--) {
    below[at] = next;
    const record = records[at]!;
    const amount = countsInSums(record) ? record.amount! : ZERO;
    const balance = printedBalance(record);
    // An amount that the person may call an operation leaves the balances past it unproven.
    const asked = record.wording === "maybe-balance" || (record.wording === "total" && record.dated);
    if (!record.sound || (asked && record.known === null && record.amount !== null)) next = null;
    else if (balance !== null) next = { balance, sum: amount, own: amount };
    else if (next !== null) next = { balance: next.balance, sum: next.sum.plus(amount), own: next.own };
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
    record.known === "balance" ||
    record.known === "total" ||
    record.wording === "balance" ||
    record.wording === "total";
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

/**
 * The findings of one table; `records` are its data records in file order. Beside a record the person is asked about, the
 * balances may fit only by leaving it out, so they then make no wordless record a total.
 */
export function findFigures(records: readonly FigureRecord[], hasBalanceColumn: boolean): Figures {
  const findings = new Map<number, Finding>();
  const sumLike = new Set<number>();
  const below = balancesBelow(records);
  let lastOperation = -1;
  // The first and last operation that carry no balance word: a «New balance» between them is no end of the table.
  let firstPlain = records.length;
  let lastPlain = -1;
  records.forEach((record, at) => {
    const operation =
      (record.known === null || record.known === "operation") &&
      record.wording !== "balance" &&
      record.wording !== "total";
    if (!operation || (record.amount === null && record.sound)) return;
    lastOperation = at;
    if (record.wording === "maybe-balance") return;
    firstPlain = Math.min(firstPlain, at);
    lastPlain = at;
  });

  let segment = emptySegment();
  let closed = false;
  // Every running sum of the table so far: a run of records that ends here is the difference of two of them.
  const sums = new Set<string>();
  let running = ZERO;
  // The balance expected here, from the last printed one; `proven` once the file has shown that it runs downwards.
  let expected: Decimal | null = null;
  let proven = false;
  // The last printed balance and the amount of its own record.
  let last = { balance: ZERO, own: ZERO };
  // ENG-06 FR 3: rows of one moment may be listed in another order than their balances follow. After a link that fails
  // among them, the last printed balance may not be the one the run ends on: it proves nothing until a later link holds.
  let shuffled = false;

  /** A neighbour is printed with the same date and time. */
  const tied = (at: number): boolean => {
    const moment = records[at]!.moment;
    return moment !== undefined && (records[at - 1]?.moment === moment || records[at + 1]?.moment === moment);
  };

  /** The printed balances fit with this amount among the operations, the file running either way. */
  const fitsAsOperation = ({ amount, balance }: FigureRecord, next: Below | null): boolean => {
    if (expected === null || !amount || amount.isZero()) return false;
    const older = last.balance.plus(last.balance).minus(expected).minus(last.own);
    if (balance !== null) return balance.equals(expected.plus(amount)) || balance.equals(older);
    if (next === null) return false;
    const rest = amount.plus(next.sum);
    return next.balance.equals(expected.plus(rest)) || next.balance.equals(older.minus(rest).plus(next.own));
  };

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
    const free = record.known === null && sound;
    let finding: Finding | null = null;
    // «New balance» that equals the balance expected here is no shop; a purchase may equal one below zero, and one
    // between operations, printed where amounts stand, may equal it by chance: without a balance column, a later printed
    // balance that confirms it keeps it a balance.
    const between =
      balance === null &&
      firstPlain < at &&
      at < lastPlain &&
      (hasBalanceColumn || below[at] === null || fitsAsOperation(record, below[at]!));
    if (
      free &&
      wording === "maybe-balance" &&
      amount &&
      (amount.isNegative() || between || shuffled || !expected?.equals(amount))
    ) {
      finding = "balance-or-operation";
    } else if (free && /^(?:maybe-)?balance$/.test(wording)) {
      const two = balance !== null && amount !== null && !balance.equals(amount);
      if (two) finding = "balance-two-values";
      else if (balance !== null || amount !== null) finding = "balance";
    } else if (free && amount !== null) {
      if (wording === "total") {
        const count = matched(amount, segment);
        if (count === 0) finding = "total-does-not-match";
        else if (count === 1) sumLike.add(index);
        else if (
          (record.dated && (lastOperation > at || !hasBalanceColumn)) ||
          fitsAsOperation(record, below[at]!)
        )
          finding = "total-or-operation";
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
          !tied(at) &&
          !shuffled &&
          proven &&
          expected !== null &&
          (balance !== null
            ? balance.equals(expected)
            : next != null && next.balance.equals(expected.plus(next.sum)));
        // Read from the newest down, the same balances may need it: then it is no proof.
        if (without && !fitsAsOperation(record, next ?? null)) finding = "total-by-balance";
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
    if (isTotal && !["total", "total-by-balance"].includes(finding ?? "total")) proven = false;
    else if (!isBalance && finding !== "total-by-balance" && (operationAfterAll || countsInSums(record)))
      add(amount!);

    const printed = isBalance ? (balance ?? amount) : printedBalance(record);
    if (!sound) {
      expected = null;
      proven = false;
    } else if (isTotal && (printed === null || finding === "total-by-balance")) return;
    else if (printed !== null) {
      const step = expected !== null && !isBalance && amount !== null ? expected.plus(amount) : null;
      proven = isBalance || (step?.equals(printed) ?? false);
      if (isBalance) shuffled = false;
      else if (tied(at)) shuffled ||= step !== null && !proven;
      else if (proven) shuffled = false;
      expected = printed;
      last = { balance: printed, own: isBalance ? ZERO : (amount ?? ZERO) };
    } else if (expected !== null && amount !== null) expected = expected.plus(amount);
  });
  if ([...findings.values()].some((finding) => finding.endsWith("-or-operation"))) {
    for (const [index, finding] of findings) {
      if (finding !== "total-by-balance") continue;
      findings.delete(index);
      sumLike.add(index);
    }
  }
  return { findings, sumLike, carryLike: carryLikeOf(records, findings) };
}
