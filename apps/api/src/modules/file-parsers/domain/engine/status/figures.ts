// The figures a statement prints beside its operations (ENG-07 FR 3, FR 4): a line with one known label and one number.
// The label says only what to compare the number with. Two figures of one kind that differ, more than one number, a date
// for a number or a figure among the operations give no figure. Lines are read once; the cells are file content.
import type { Decimal } from "@willowsum/domain-kernel";

import { isCurrencyBeside, shortForm } from "../currency/beside.ts";
import { isCurrencyText, mentionOf, type Mention } from "../currency/mention.ts";
import { parseDate } from "../dates/parse.ts";
import { monthOfName } from "../dates/month-names.ts";
import { parseNumber, valueOf, type DecimalMark, type ParsedNumber } from "../numbers/parse.ts";
import { MAX_SHAPED_CHARS } from "../table/shape.ts";
import { sideOfWord } from "../direction/words.ts";
import type { BalanceMeaning } from "../facts/checks.ts";
import { DIRECTION_WORDS } from "../table/figure-words.ts";
import { isNoValue } from "../table/values.ts";
import { stripInvisible } from "../text/clean.ts";
import { addedWords } from "../words/hints.ts";
import type { PrintedFigure, PrintedFigures } from "./decide.ts";
import * as words from "./words.ts";

export type FigureKind = keyof PrintedFigures;
/** «balanceOn»: a balance that only its date makes an opening or a closing one. */
export type LineKind = FigureKind | "balanceOn";

export interface FigureLine {
  readonly record: number;
  readonly kind: LineKind;
  /** The cell of the number; null when the line has not exactly one. */
  readonly column: number | null;
  readonly number: ParsedNumber | null;
  /** What the line says of a currency. */
  readonly mention: Mention;
  /** The ISO date of a «balanceOn» line. */
  readonly on?: string;
  /** The record of the labels, where the number stands under its label. */
  readonly above?: number;
}

const wordsOf = (text: string): string[] =>
  stripInvisible(text)
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "");
const setOf = (list: readonly string[]) => new Set(list.map((entry) => wordsOf(entry).join(" ")));

const OPENING = setOf(words.OPENING_PHRASES);
const CLOSING = setOf(words.CLOSING_PHRASES);
const TURNOVER = setOf(words.TURNOVER_WORDS);
const COUNT = setOf(words.COUNT_WORDS);
const IN = setOf([...DIRECTION_WORDS.in, ...addedWords("in"), ...words.MORE_IN]);
const OUT = setOf([...DIRECTION_WORDS.out, ...addedWords("out"), ...words.MORE_OUT]);
const JOINING = setOf([...words.JOINING_WORDS, ...words.ALL_COUNT_WORDS]);
const DATED = setOf(words.DATED_BALANCE_PHRASES);
const NOUNS = setOf(words.OPERATION_NOUNS);
const SINGLE_NOUNS = setOf(words.SINGLE_OPERATION_NOUNS);
const BARE_IN = setOf(words.BARE_TURNOVERS_IN);
const BARE_OUT = setOf(words.BARE_TURNOVERS_OUT);
const NOT_TOTALLED = setOf(words.NOT_TOTALLED);
const BOOKED = setOf(words.BOOKED_WORDS);
const PREPOSITIONS = setOf(words.CURRENCY_PREPOSITIONS);
const PHRASES = [
  ["opening", OPENING],
  ["closing", CLOSING],
  ["dated", DATED],
  ["turnover", TURNOVER],
  ["count", COUNT],
  ["in", IN],
  ["out", OUT],
  ["in", BARE_IN],
  ["out", BARE_OUT],
] as const;
const LONGEST = Math.max(...PHRASES.flatMap(([, set]) => [...set].map((entry) => entry.split(" ").length)));
const MAX_WORDS = 16;
/** More figures than this in one row are no summary; the bound keeps the work linear in the cells of a hostile row. */
const MAX_FIGURES_IN_ROW = 16;

const isFiller = (word: string): boolean =>
  JOINING.has(word) ||
  /^\p{N}+$/u.test(word) ||
  monthOfName(word) !== null ||
  isCurrencyText(word.toUpperCase());

/** The kind the whole label names, or null: one unknown word and it names nothing. */
export function kindOfLabel(label: string): LineKind | null {
  // «In EUR» names the currency, not the money that came in; «money in» and «paid in» keep their word.
  const own = wordsOf(label).filter(
    (word, at, all) =>
      !PREPOSITIONS.has(word) ||
      !isCurrencyText((all[at + 1] ?? "").toUpperCase()) ||
      BARE_IN.has(`${all[at - 1]} ${word}`),
  );
  // «Saldo contabile finale»: the adjective stands only in a label of a balance.
  const plainer = own.filter((word) => !BOOKED.has(word));
  if (plainer.length < own.length) {
    const kind = kindOfWords(plainer);
    if (kind === "opening" || kind === "closing" || kind === "balanceOn") return kind;
  }
  return kindOfWords(own);
}

function kindOfWords(own: readonly string[]): LineKind | null {
  if (own.length === 0 || own.length > MAX_WORDS) return null;
  const seen = new Set<string>();
  let [bare, noun, single, charges] = [false, false, false, false];
  for (let at = 0; at < own.length;) {
    let taken = 0;
    for (let size = Math.min(LONGEST, own.length - at); size > 0 && taken === 0; size--) {
      const phrase = own.slice(at, at + size).join(" ");
      const found = PHRASES.find(([, set]) => set.has(phrase));
      if (found) {
        seen.add(found[0]);
        bare ||= BARE_IN.has(phrase) || BARE_OUT.has(phrase);
        charges ||= NOT_TOTALLED.has(phrase);
        taken = size;
      }
    }
    const word = own[at]!;
    const rest = taken ? own.slice(at, at + taken) : [word];
    noun ||= rest.some((one) => NOUNS.has(one));
    single ||= SINGLE_NOUNS.has(word) && taken === 0;
    if (taken === 0 && !SINGLE_NOUNS.has(word) && !NOUNS.has(word) && !isFiller(word)) return null;
    at += taken || 1;
  }
  if (single && !own.includes("count")) return null;
  const ends = (["opening", "closing"] as const).filter((end) => seen.has(end));
  const sides = (["in", "out"] as const).filter((side) => seen.has(side));
  const headed = seen.has("turnover") || seen.has("count");
  if (ends.length > 0) {
    return ends.length === 1 && sides.length === 0 && !headed && !seen.has("dated") ? ends[0]! : null;
  }
  if (seen.has("dated")) {
    const stray = own.some((one) => /^\p{N}+$/u.test(one) || monthOfName(one) !== null);
    return sides.length === 0 && !headed && !noun && !stray ? "balanceOn" : null;
  }
  if (seen.has("count") && sides.length === 0) return noun || single ? "countAll" : null;
  // A turnover without a word of a total: «money in», «paid out».
  if (sides.length !== 1 || (!headed && !bare) || charges) return null;
  const side = sides[0] === "in" ? "In" : "Out";
  return seen.has("count") ? `count${side}` : `turnover${side}`;
}

/** Whether only the bare words «money in» and the like make this label a turnover. */
const isBare = (label: string): boolean =>
  !!kindOfLabel(label)?.startsWith("turnover") && !wordsOf(label).some((word) => TURNOVER.has(word));

/** The side a mark after a number says («100.00 CR»), by the direction dictionary. */
const markedSide = ({ after }: ParsedNumber): "in" | "out" | null => {
  const side = sideOfWord(after);
  return side === "in" || side === "out" ? side : null;
};

const numberOf = (text: string) =>
  parseNumber(
    text,
    (beside, place) =>
      isCurrencyBeside(beside.trim()) ||
      (place === "after" && markedSide({ after: beside } as ParsedNumber) !== null),
  );

/** A mark of a side says something only of a balance: elsewhere a marked number is not read. */
const marksAllowed = (kind: LineKind, number: ParsedNumber | null): boolean =>
  !number || !markedSide(number) || kind === "opening" || kind === "closing" || kind === "balanceOn";

/**
 * What a line and the texts beside its number say of a currency. A short form («Ft», «TL») counts only right beside a
 * number: in running text it may be any word.
 */
export function mentionWithBeside(line: string, beside: readonly (string | null | undefined)[]): Mention {
  const said = mentionOf(line, "line");
  const short = beside.flatMap((text) => shortForm(text?.trim() ?? "") ?? []);
  return short.length === 0 ? said : { codes: said.codes, shared: [...said.shared, short] };
}
const DATE = /(?<![\d.,])(?:\d{1,2}([./-])\d{1,2}\1\d{2,4}|\d{4}-\d{2}-\d{2})(?![\d.,]*\d)/g;
/** «30 April 2026», «April 30, 2026». The month is checked by the date code. */
const NAMED_DATE =
  /(?<![\p{L}\d])(?:\d{1,2}[ .-]{1,2}\p{L}{3,14}\.?[ .-]\d{4}|\p{L}{3,14}\.? \d{1,2},? \d{4})(?!\d)/gu;
/** «Closing balance: 1 000,00»: a label, then what is written after it. */
const LABELLED = /^([^\d]*?)\s*[:=]?\s*((?:[-−+(]\s*)?(?:\p{Sc}\s*)?\d.*)$/su;

/** The one day a text names with a full year; null where it reads in two ways or in none. */
function dayOf(text: string): string | null {
  const parsed = parseDate(text);
  if (!parsed || parsed.short || parsed.era || parsed.doubtfulMonth) return null;
  const days = new Set(
    parsed.candidates.map(({ year, month, day }) =>
      year === null ? "" : `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    ),
  );
  const [day] = days;
  return days.size === 1 && day ? day : null;
}

interface Piece {
  readonly column: number;
  /** Null for a cell that is a number alone. */
  readonly label: string | null;
  /** The number written in this cell, after its label or alone. */
  readonly number: ParsedNumber | null;
  readonly numbered: boolean;
}

interface RowRead {
  readonly pieces: readonly Piece[];
  /** The dates written in the row, as days; null for one that is no single day. */
  readonly days: readonly (string | null)[];
  /** A date stands before every word: the row of a table, not a label. */
  readonly dateFirst: boolean;
}

function readRow(row: readonly string[]): RowRead {
  const pieces: Piece[] = [];
  const days: (string | null)[] = [];
  let dateFirst = false;
  const dated = (text: string) => {
    days.push(dayOf(text));
    dateFirst ||= pieces.every((piece) => piece.label === null);
  };
  for (let column = 0; column < row.length; column++) {
    const cell = row[column]!.slice(0, MAX_SHAPED_CHARS).trim();
    if (isNoValue(cell)) continue;
    const date = parseDate(cell);
    // «1.00» has the shape of a date and names no day: it is a number.
    if (date && date.candidates.length > 0) {
      // «12.05» is a sum as often as a day: only a date with a year is one of the row.
      if (date.candidates.some(({ year }) => year !== null)) dated(cell);
      continue;
    }
    const whole = numberOf(cell);
    if (whole) {
      pieces.push({ column, label: null, number: whole, numbered: true });
      continue;
    }
    const without = (text: string, pattern: RegExp) =>
      text.replace(pattern, (found) => {
        if (pattern === NAMED_DATE && !parseDate(found)) return found;
        const before = cell.slice(0, cell.indexOf(found));
        days.push(dayOf(found));
        dateFirst ||= pieces.every((piece) => piece.label === null) && !/\p{L}/u.test(before);
        return " ";
      });
    const text = without(without(cell, DATE), NAMED_DATE)
      .replace(/\s{3,}/g, "  ")
      .trim();
    const split = LABELLED.exec(text);
    const after = split ? numberOf(split[2]!) : null;
    pieces.push({ column, label: after ? split![1]! : text, number: after, numbered: after !== null });
  }
  return { pieces, days, dateFirst };
}

/** The label and number pairs of a row that alternates them, every label of a known kind; else null. */
function pairsOf(pieces: readonly Piece[]): { kind: LineKind; label: string; own: Piece }[] | null {
  const pairs: { kind: LineKind; label: string; own: Piece }[] = [];
  let label: string | null = null;
  for (const piece of pieces) {
    if (piece.label !== null) {
      if (label !== null) return null;
      label = piece.label;
    }
    if (!piece.numbered) continue;
    const kind = label === null ? null : kindOfLabel(label);
    if (!kind || pairs.length === MAX_FIGURES_IN_ROW) return null;
    pairs.push({ kind, label: label!, own: piece });
    label = null;
  }
  return pairs.length > 1 && label === null ? pairs : null;
}

/** A row of labels with the numbers right under them, one figure each; null where any cell says otherwise. */
function stackedOf(
  labels: readonly string[],
  under: readonly string[],
): { kind: LineKind; label: string; column: number; number: ParsedNumber }[] | null {
  const filled = (row: readonly string[]) =>
    row.flatMap((cell, column) => (isNoValue(cell.trim()) ? [] : [column]));
  const columns = filled(labels);
  const numbered = filled(under);
  if (columns.length < 2 || columns.length > MAX_FIGURES_IN_ROW) return null;
  if (numbered.length !== columns.length) return null;
  const found: { kind: LineKind; label: string; column: number; number: ParsedNumber }[] = [];
  for (let at = 0; at < columns.length; at++) {
    const column = columns[at]!;
    const label = labels[column]!.slice(0, MAX_SHAPED_CHARS).trim();
    const kind = numbered[at] === column && !/\p{N}/u.test(label) ? kindOfLabel(label) : null;
    const cell = under[column]!.slice(0, MAX_SHAPED_CHARS).trim();
    const dated = parseDate(cell)?.candidates.some(({ year }) => year !== null);
    const number = dated ? null : numberOf(cell);
    if (!kind || kind === "balanceOn" || !number || !marksAllowed(kind, number)) return null;
    found.push({ kind, label, column, number });
  }
  return found;
}

/** The figure lines among these records; the cells of each are read once or twice. */
export function figureLines(cells: readonly (readonly string[])[], records: Iterable<number>): FigureLine[] {
  const found: FigureLine[] = [];
  const wanted = new Set(records);
  const under = new Set<number>();
  for (const record of wanted) {
    if (under.has(record)) continue;
    const row = cells[record] ?? [];
    const stacked = wanted.has(record + 1) ? stackedOf(row, cells[record + 1] ?? []) : null;
    if (stacked) {
      under.add(record + 1);
      const line = [...row, ...cells[record + 1]!].join(" ");
      for (const { kind, column, number } of stacked) {
        const mention = mentionWithBeside(line, [number.before, number.after]);
        found.push({ record: record + 1, above: record, kind, column, number, mention });
      }
      continue;
    }
    const { pieces, days, dateFirst } = readRow(row);
    const push = (kind: LineKind, label: string, numbers: readonly Piece[]) => {
      // «Paid in» beside a date may be the description of an operation.
      if (days.length > 0 && isBare(label)) return;
      if (numbers.some(({ number }) => !marksAllowed(kind, number))) return;
      const one = numbers.length === 1 ? numbers[0]! : null;
      const on = days.length === 1 ? days[0]! : null;
      // A balance with no end named counts only with one day and one number, written as a label and not as a row.
      if (kind === "balanceOn" && (!on || !one || dateFirst)) return;
      found.push({
        record,
        kind,
        column: one?.column ?? null,
        number: one?.number ?? null,
        mention: mentionWithBeside(row.join(" "), [one?.number?.before, one?.number?.after]),
        ...(kind === "balanceOn" && { on: on! }),
      });
    };
    const pairs = pairsOf(pieces);
    if (pairs) {
      for (const { kind, label, own } of pairs) push(kind, label, [own]);
      continue;
    }
    const label = pieces.flatMap((piece) => piece.label ?? []).join(" ");
    const kind = kindOfLabel(label);
    if (kind)
      push(
        kind,
        label,
        pieces.filter((piece) => piece.numbered),
      );
  }
  return found;
}

/** The value under the file's number rule; without one, only a number that reads the same both ways. */
function valueUnder(number: ParsedNumber, mark: DecimalMark | null): Decimal | null {
  if (mark) return valueOf(number, mark);
  const [dot, comma] = [valueOf(number, "dot"), valueOf(number, "comma")];
  return dot && comma && !dot.equals(comma) ? null : (dot ?? comma);
}

/**
 * The value of a balance printed with a mark, as the balance cells of a table take it: the mark of the other side of zero
 * («DR» of money) puts it below zero. On a debt account «CR» is that mark, and alone it is not proven (no chain turns
 * it), so the number is not read; neither is it without a sign of money or debt, or beside a sign of its own.
 */
function signed(number: ParsedNumber, value: Decimal | null, means: BalanceMeaning | null): Decimal | null {
  const side = markedSide(number);
  if (!side || !value) return value;
  if (number.sign || !means) return null;
  if (means === "money") return side === "out" ? value.negated() : value;
  return side === "out" ? value : null;
}

export interface FigureScope {
  readonly mark: DecimalMark | null;
  /** What the balances of the account are; a marked number is read only where it is known. */
  readonly means?: BalanceMeaning | null;
  /** The records that are operations: no figure is read from one, and none stands among them. */
  readonly operations: ReadonlySet<number>;
  /** The currency of the group; null when not known, undefined where any one is taken. */
  readonly currency: string | null | undefined;
  /** The file holds several currencies: a figure belongs to one only when its line names it. */
  readonly several: boolean;
}

/** Whether what the line says of a currency lets the figure be the group's. */
export function belongs(
  { mention }: FigureLine,
  { currency, several }: Pick<FigureScope, "currency" | "several">,
): boolean {
  const { codes, shared } = mention;
  if (currency === undefined) return codes.length <= 1;
  if (currency === null) return !several && codes.length === 0;
  if (several) return codes.length === 1 && codes[0] === currency;
  return codes.every((code) => code === currency) && shared.every((own) => own.includes(currency));
}

/** The dates the operations of a group run between, and the period the file prints. */
export interface Days {
  readonly first: string;
  readonly last: string;
  readonly period: { readonly from: string; readonly to: string } | null;
}

/** Null without operations and where the date of one is not known. */
export function daysOf(dates: readonly (string | null | undefined)[], period: Days["period"]): Days | null {
  let [first, last] = ["", ""];
  for (const date of dates) {
    if (!date) return null;
    if (first === "" || date < first) first = date;
    if (date > last) last = date;
  }
  return first === "" ? null : { first, last, period };
}

const dayBefore = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The end of the statement a line speaks of: what it names, or for a balance on a date what the date tells. */
function endOf({ kind, on }: FigureLine, days: Days | null): "opening" | "closing" | null {
  if (kind === "opening" || kind === "closing") return kind;
  if (kind !== "balanceOn" || !days) return null;
  const { first, last, period } = days;
  if (!period) return on === last ? "closing" : null;
  if (on! >= last && on! <= period.to) return "closing";
  return on! < first && on! >= dayBefore(period.from) ? "opening" : null;
}

/**
 * Whether all the lines of an opening or a closing balance, and what `beside` them names a currency, may speak of one:
 * the one of the operations where it is known. A sign counts by its candidates, so «$» and «€» are two.
 */
export function endsShareCurrency(
  lines: readonly FigureLine[],
  currency: string | null,
  beside: readonly FigureLine["mention"][] = [],
  days: Days | null = null,
): boolean {
  const ends = lines.filter((line) => endOf(line, days) !== null);
  const said = [...ends.map(({ mention }) => mention), ...beside].flatMap(({ codes, shared }) => [
    ...codes.map((code) => [code]),
    ...shared,
  ]);
  const candidates = currency === null ? (said[0] ?? []) : [currency];
  return said.length === 0 || candidates.some((code) => said.every((own) => own.includes(code)));
}

const UNREADABLE: PrintedFigure = Object.freeze({ unavailable: "figure-unreadable" });

export function printedFigures(
  lines: readonly FigureLine[],
  scope: FigureScope,
  days: Days | null = null,
): PrintedFigures {
  let [first, last] = [Infinity, -Infinity];
  for (const record of scope.operations) {
    first = Math.min(first, record);
    last = Math.max(last, record);
  }
  type Found = { -readonly [K in FigureKind]?: PrintedFigure };
  // The lines that name their end, and the balances that only a date places.
  const [named, dated]: [Found, Found] = [{}, {}];
  for (const line of lines) {
    const { record, column, number, above } = line;
    if (scope.operations.has(record) || !belongs(line, scope)) continue;
    if (above !== undefined && scope.operations.has(above)) continue;
    const kind = line.kind === "balanceOn" ? endOf(line, days) : line.kind;
    if (!kind) continue;
    const among = record > first && record < last;
    // A balance on a date among the operations is a line of the table, not a figure.
    if (line.kind === "balanceOn" && among) continue;
    const found = line.kind === "balanceOn" ? dated : named;
    const value = number && signed(number, valueUnder(number, scope.mark), scope.means ?? null);
    const counted = !kind.startsWith("count") || (value?.isInteger() && !value.isNegative());
    const had = found[kind];
    if (column === null || !value || !counted || among) found[kind] = UNREADABLE;
    else if (!had) found[kind] = { record, column, value };
    else if ("value" in had && !had.value.equals(value)) found[kind] = UNREADABLE;
  }
  // The printed opening and closing lines win.
  return { ...dated, ...named };
}

/** The number of the line under the file's rule. */
export const figureValue = (
  { number }: FigureLine,
  mark: DecimalMark | null,
  means: BalanceMeaning | null,
): Decimal | null => number && signed(number, valueUnder(number, mark), means);
