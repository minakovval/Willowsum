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
import { DIRECTION_WORDS } from "../table/figure-words.ts";
import { isNoValue } from "../table/values.ts";
import { stripInvisible } from "../text/clean.ts";
import { addedWords } from "../words/hints.ts";
import type { PrintedFigure, PrintedFigures } from "./decide.ts";
import * as words from "./words.ts";

export type FigureKind = keyof PrintedFigures;

export interface FigureLine {
  readonly record: number;
  readonly kind: FigureKind;
  /** The cell of the number; null when the line has not exactly one. */
  readonly column: number | null;
  readonly number: ParsedNumber | null;
  /** What the line says of a currency. */
  readonly mention: Mention;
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
const JOINING = setOf(words.JOINING_WORDS);
const LONGEST = Math.max(
  ...[...OPENING, ...CLOSING, ...TURNOVER, ...IN, ...OUT].map((entry) => entry.split(" ").length),
);
const MAX_WORDS = 16;

const isFiller = (word: string): boolean =>
  JOINING.has(word) ||
  /^\p{N}+$/u.test(word) ||
  monthOfName(word) !== null ||
  isCurrencyText(word.toUpperCase());

/** The kind the whole label names, or null: one unknown word and it names nothing. */
export function kindOfLabel(label: string): FigureKind | null {
  const own = wordsOf(label);
  if (own.length === 0 || own.length > MAX_WORDS) return null;
  const seen = new Set<string>();
  for (let at = 0; at < own.length;) {
    let taken = 0;
    for (let size = Math.min(LONGEST, own.length - at); size > 0 && taken === 0; size--) {
      const phrase = own.slice(at, at + size).join(" ");
      const found = (
        [
          ["opening", OPENING],
          ["closing", CLOSING],
          ["turnover", TURNOVER],
          ["count", COUNT],
          ["in", IN],
          ["out", OUT],
        ] as const
      ).find(([, set]) => set.has(phrase));
      if (found) {
        seen.add(found[0]);
        taken = size;
      }
    }
    if (taken === 0 && !isFiller(own[at]!)) return null;
    at += taken || 1;
  }
  const ends = (["opening", "closing"] as const).filter((end) => seen.has(end));
  const sides = (["in", "out"] as const).filter((side) => seen.has(side));
  const headed = seen.has("turnover") || seen.has("count");
  if (ends.length > 0) return ends.length === 1 && sides.length === 0 && !headed ? ends[0]! : null;
  if (!headed || sides.length !== 1) return null;
  const side = sides[0] === "in" ? "In" : "Out";
  return seen.has("count") ? `count${side}` : `turnover${side}`;
}

const numberOf = (text: string) => parseNumber(text, (beside) => isCurrencyBeside(beside.trim()));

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
/** «Closing balance: 1 000,00»: a label, then what is written after it. */
const LABELLED = /^([^\d]*?)\s*[:=]?\s*((?:[-−+(]\s*)?(?:\p{Sc}\s*)?\d.*)$/su;

/** The figure lines among these records; the cells of each are read once. */
export function figureLines(cells: readonly (readonly string[])[], records: Iterable<number>): FigureLine[] {
  const found: FigureLine[] = [];
  for (const record of records) {
    const labels: string[] = [];
    const numbers: { column: number; number: ParsedNumber | null }[] = [];
    const row = cells[record] ?? [];
    for (let column = 0; column < row.length; column++) {
      const cell = row[column]!.slice(0, MAX_SHAPED_CHARS).trim();
      if (isNoValue(cell) || parseDate(cell)) continue;
      const whole = numberOf(cell);
      if (whole) {
        numbers.push({ column, number: whole });
        continue;
      }
      const text = cell
        .replace(DATE, " ")
        .replace(/\s{3,}/g, "  ")
        .trim();
      const split = LABELLED.exec(text);
      const after = split ? numberOf(split[2]!) : null;
      labels.push(after ? split![1]! : text);
      if (after) numbers.push({ column, number: after });
    }
    const label = labels.join(" ");
    const kind = kindOfLabel(label);
    if (!kind) continue;
    const one = numbers.length === 1 ? numbers[0]! : null;
    found.push({
      record,
      kind,
      column: one?.column ?? null,
      number: one?.number ?? null,
      mention: mentionWithBeside(row.join(" "), [one?.number?.before, one?.number?.after]),
    });
  }
  return found;
}

/** The value under the file's number rule; without one, only a number that reads the same both ways. */
function valueUnder(number: ParsedNumber, mark: DecimalMark | null): Decimal | null {
  if (mark) return valueOf(number, mark);
  const [dot, comma] = [valueOf(number, "dot"), valueOf(number, "comma")];
  return dot && comma && !dot.equals(comma) ? null : (dot ?? comma);
}

export interface FigureScope {
  readonly mark: DecimalMark | null;
  /** The records that are operations: no figure is read from one, and none stands among them. */
  readonly operations: ReadonlySet<number>;
  /** The currency of the group; null when not known, undefined where any one is taken. */
  readonly currency: string | null | undefined;
  /** The file holds several currencies: a figure belongs to one only when its line names it. */
  readonly several: boolean;
}

/** Whether what the line says of a currency lets the figure be the group's. */
function belongs({ mention }: FigureLine, { currency, several }: FigureScope): boolean {
  const { codes, shared } = mention;
  if (currency === undefined) return codes.length <= 1;
  if (currency === null) return !several && codes.length === 0;
  if (several) return codes.length === 1 && codes[0] === currency;
  return codes.every((code) => code === currency) && shared.every((own) => own.includes(currency));
}

/**
 * Whether all the lines of an opening or a closing balance, and what `beside` them names a currency, may speak of one:
 * the one of the operations where it is known. A sign counts by its candidates, so «$» and «€» are two.
 */
export function endsShareCurrency(
  lines: readonly FigureLine[],
  currency: string | null,
  beside: readonly FigureLine["mention"][] = [],
): boolean {
  const ends = lines.filter(({ kind }) => kind === "opening" || kind === "closing");
  const said = [...ends.map(({ mention }) => mention), ...beside].flatMap(({ codes, shared }) => [
    ...codes.map((code) => [code]),
    ...shared,
  ]);
  const candidates = currency === null ? (said[0] ?? []) : [currency];
  return said.length === 0 || candidates.some((code) => said.every((own) => own.includes(code)));
}

const UNREADABLE: PrintedFigure = Object.freeze({ unavailable: "figure-unreadable" });

export function printedFigures(lines: readonly FigureLine[], scope: FigureScope): PrintedFigures {
  let [first, last] = [Infinity, -Infinity];
  for (const record of scope.operations) {
    first = Math.min(first, record);
    last = Math.max(last, record);
  }
  const found: { -readonly [K in FigureKind]?: PrintedFigure } = {};
  for (const line of lines) {
    const { record, kind, column, number } = line;
    if (scope.operations.has(record) || !belongs(line, scope)) continue;
    const value = number && valueUnder(number, scope.mark);
    const counted = !kind.startsWith("count") || (value?.isInteger() && !value.isNegative());
    const among = record > first && record < last;
    const had = found[kind];
    if (column === null || !value || !counted || among) found[kind] = UNREADABLE;
    else if (!had) found[kind] = { record, column, value };
    else if ("value" in had && !had.value.equals(value)) found[kind] = UNREADABLE;
  }
  return found;
}

/** The number of the line under the file's rule. */
export const figureValue = ({ number }: FigureLine, mark: DecimalMark | null): Decimal | null =>
  number && valueUnder(number, mark);
