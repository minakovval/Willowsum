// The coarse shape of a cell (ENG-02 FR 1): what it looks like, never its value. No language word, no date or number
// reading: those belong to the parts that have the whole column.
import { asSigns, isCurrencyBeside } from "../currency/beside.ts";
import { stripInvisible } from "../text/clean.ts";

export type CellShape = "empty" | "date" | "figure" | "currency" | "text";

/** A longer cell is text: no date or figure is that long, and it bounds the work of the expressions. */
export const MAX_SHAPED_CHARS = 64;

const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s?[AP]M)?`;
const TIME_ALONE = new RegExp(`^${TIME}$`, "u");
const DATE = new RegExp(
  String.raw`^(?:(?:\d{4}(?:[-/]|\. ?)\d{1,2}(?:[-/]|\. ?)\d{1,2}\.?|\d{1,2}[-./]\d{1,2}[-./](?:\d{4}|\d{2})|\d{1,2}\.\d{1,2}\.|\d{8}(?=[ T]\d)|\d{1,2}[ -]\p{L}{3,9}\.?[ -](?:\d{4}|\d{2}))(?:[ T]${TIME}(?:Z|[+-]\d{2}:?\d{2})?)?|${TIME})$`,
  "u",
);
// A grouping separator is required in every group, so the alternatives cannot backtrack into each other.
const DIGITS = String.raw`(?:\d{1,3}(?:[ \u00a0\u202f.,'’]\d{2,3})+|\d+)(?:[.,]\d+)?`;
const CODE = String.raw`(?:\p{Sc}|[A-Z]{3})`;
const FIGURE = new RegExp(
  String.raw`^\(?[+\-−]?\s?(?:${CODE}\s?)?[+\-−]?${DIGITS}(?:\s?${CODE})?\s?[-−]?%?\)?$`,
  "u",
);
const CURRENCY = /^(?:\p{Sc}|[A-Z]{3})$/u;

// Not with hyphens: «'00-00-00» is how a sort code is written.
const MARKED_DATE = /^'\d{1,2}([/.])\d{1,2}(?:\1(?:\d{2}){1,2})?$/;

/** A spreadsheet writes `'` before a value to keep it as text («'28/10»): the mark is no part of a date. */
export const unmarkedText = (text: string): string => (MARKED_DATE.test(text) ? text.slice(1) : text);

/** A time with no date: a shape of a date cell that tells no day. */
export const isTimeAlone = (cell: string): boolean =>
  cell.length <= MAX_SHAPED_CHARS && TIME_ALONE.test(stripInvisible(cell).trim());

const DIGIT = /\d/;
const WORD_ALONE = /^\p{L}{1,4}[.$]?$/u;
// Every currency written in letters has two of them or a «$» after one.
const MAY_BE_WRITTEN = /\p{L}[\p{L}$]/u;

export function cellShape(cell: string): CellShape {
  if (cell.length > MAX_SHAPED_CHARS) return "text";
  const seen = stripInvisible(cell).trim();
  if (seen === "") return "empty";
  if (DATE.test(unmarkedText(seen))) return "date";
  // Without a digit a text is no figure, and most texts are no word at all: neither is rewritten.
  if (!DIGIT.test(seen)) {
    return CURRENCY.test(seen) || (WORD_ALONE.test(seen) && isCurrencyBeside(seen)) ? "currency" : "text";
  }
  return FIGURE.test(MAY_BE_WRITTEN.test(seen) ? asSigns(seen) : seen) ? "figure" : "text";
}
