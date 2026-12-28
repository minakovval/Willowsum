// What a cell of a date, amount or balance column means (ENG-02 FR 8, FR 9), before any reader sees it. No language
// word: the «no value» marks are the fixed list of the requirement.
import { TABLE_LIMITS } from "../../table.ts";
import { asSigns } from "../currency/beside.ts";
import { stripInvisible } from "../text/clean.ts";
import { isDateCell } from "./records.ts";
import { cellShape, MAX_SHAPED_CHARS, type CellShape } from "./shape.ts";

/** ENG-02 FR 9: in a date, amount or balance column these mean «no value», never zero. In a description they are text. */
export const NO_VALUE_MARKS: ReadonlySet<string> = new Set(["-", "—", "x", "na", "n/a", "null"]);

export function isNoValue(cell: string): boolean {
  if (cell.length > MAX_SHAPED_CHARS) return false;
  const seen = stripInvisible(cell).trim().toLowerCase();
  return seen === "" || NO_VALUE_MARKS.has(seen);
}

export const valueShape = (cell: string): CellShape => (isNoValue(cell) ? "empty" : cellShape(cell));

// The sign, a currency sign, a code or a short word, the digits with their separators, and a currency sign or a word of
// four letters. A longer word before the digits that is no code needs a sign («грн -5»): «Fee 1» is a header's.
const WORDED_AMOUNT =
  /^\(?[+\-−]?\s?(?:\p{Sc}\s?|[A-Z]{3}\s?|\p{L}{1,2}[.$]?\s|\p{L}{3,4}\.?\s?(?=[+\-−]))?[+\-−]?\d[\d \u00a0\u202f'’.,]*[-–—]?\s?(?:\p{Sc}|\p{L}{1,4}\.?)?\)?$/u;

const DAY_AND_MONTH = /^\d{1,2}[ -]\p{L}{3,9}\.?$/u;

/**
 * The shape of a cell where no column tells it: a day with a month («03 Mar») is a date, and a number with a short word
 * («-120,50 грн», «5.-», «Rs 5») is a figure, as in a row and not in a header.
 */
export function rowShape(cell: string): CellShape {
  const shape = cellShape(cell);
  if (shape === "date" || shape === "empty" || cell.length > MAX_SHAPED_CHARS) return shape;
  const seen = stripInvisible(cell).trim();
  if (isDateCell(seen) || DAY_AND_MONTH.test(seen)) return "date";
  return WORDED_AMOUNT.test(seen) ? "figure" : shape;
}

/** The number of cells up to the last one that is not blank. */
export function extentOf(cells: readonly string[]): number {
  let length = cells.length;
  while (length > 0 && cells[length - 1]!.trim() === "") length--;
  return length;
}

// Every part is optional and of a fixed length, so there is nothing to backtrack over.
const SHORT_INTEGER = /^\(?\s?[+\-−]?\s?(?:\p{Sc}|[A-Z]{3})?\s?[+\-−]?\d{1,3}$/u;
const THREE_DIGITS = /^\d{3}(?!\d)/;

/** ENG-02 FR 8: `-1` followed by `200.00` may be one amount that an unquoted thousands comma cut in two. */
export function looksCutAt(cells: readonly string[], column: number): boolean {
  const amount = stripInvisible((cells[column] ?? "").slice(0, MAX_SHAPED_CHARS)).trim();
  return (
    amount.length <= 12 &&
    SHORT_INTEGER.test(asSigns(amount)) &&
    THREE_DIGITS.test(stripInvisible((cells[column + 1] ?? "").slice(0, MAX_SHAPED_CHARS)).trim())
  );
}

/**
 * The amount columns whose next column is mostly empty or text, so that a figure there is suspect. It is judged over the
 * records that do not look cut themselves; a tie, or no such record at all, counts as suspect: the record then waits for
 * a person instead of becoming an operation of the wrong amount.
 */
export function cutColumns(
  records: Iterable<readonly string[]>,
  amountColumns: readonly number[],
): ReadonlySet<number> {
  const balance = new Map(amountColumns.map((column) => [column, 0]));
  for (const cells of records) {
    for (const [column, seen] of balance) {
      if (looksCutAt(cells, column)) continue;
      const shape = valueShape(cells[column + 1] ?? "");
      balance.set(column, seen + (shape === "figure" || shape === "date" ? -1 : 1));
    }
  }
  return new Set([...balance].filter(([, seen]) => seen >= 0).map(([column]) => column));
}

/**
 * Whether a record has both a date and a figure in columns that are mostly dates and mostly figures among the filled
 * cells of the rows, whatever its own number of cells. The columns are looked at only when a record asks.
 */
export function rowShapeOf(
  rows: readonly (readonly string[])[],
  width: number,
): (cells: readonly string[]) => boolean {
  let mostly: readonly (CellShape | null)[] | null = null;
  const columns = () =>
    Array.from({ length: width }, (_, column) => {
      let filled = 0;
      let dates = 0;
      let figures = 0;
      for (const row of rows) {
        const shape = valueShape(row[column] ?? "");
        if (shape === "empty") continue;
        filled++;
        if (shape === "date") dates++;
        else if (shape === "figure") figures++;
      }
      if (dates * 2 > filled) return "date";
      return figures * 2 > filled ? "figure" : null;
    });
  return (cells) => {
    const shapes = cells.slice(0, width).map(cellShape);
    if (!shapes.includes("date") || !shapes.includes("figure")) return false;
    mostly ??= columns();
    return (["date", "figure"] as const).every((wanted) =>
      shapes.some((shape, column) => shape === wanted && mostly![column] === wanted),
    );
  };
}

/** A date, a figure and one more filled cell: the only row of a table without a header looks so too. */
export function looksLikeRow(cells: readonly string[]): boolean {
  const shapes = cells.map(rowShape);
  return (
    shapes.includes("date") &&
    shapes.includes("figure") &&
    shapes.filter((shape) => shape !== "empty").length >= 3
  );
}

/** How much of the start and of the end of a long text is parted: a row has its date and amount at the ends. */
const HEAD_CHARS = 1_000;
const TAIL_CHARS = 200;
const YEAR = /^\s*(?:19|20)\d\d\s*$/;

const endsOf = (text: string): string =>
  text.length > HEAD_CHARS + TAIL_CHARS ? text.slice(0, HEAD_CHARS) + text.slice(-TAIL_CHARS) : text;

/** A date and an amount and nothing else; the year of «5 March, 2026» is no amount. */
const isDateAndAmount = (parts: readonly string[]): boolean =>
  parts.length === 2 &&
  parts.some((part) => rowShape(part) === "date") &&
  parts.some((part) => rowShape(part) === "figure" && !YEAR.test(part));

/** A row of another delimiter, in one cell or parted at the commas of its text: other readings of the file may split it. */
export const looksUnsplit = (cells: readonly string[]): boolean =>
  [...cells, cells.join(",")]
    .flatMap((cell) => {
      const seen = endsOf(cell);
      const parted = [";", ",", "|", "\t", / {2,}/].map((by) => ({
        parts: seen.split(by, 64),
        timed: false,
      }));
      // A colon also parts the hours of a time, so two parts of it say nothing.
      return [...parted, { parts: seen.split(":", 64), timed: true }];
    })
    .some(
      ({ parts, timed }) => (parts.length > 2 && looksLikeRow(parts)) || (!timed && isDateAndAmount(parts)),
    );

/**
 * Whether a record outside every table may be a lost row: a cell is a date or a figure, or the record is one cell (a
 * line that was not split) holding both.
 */
export function looksLikeData(cells: readonly string[]): boolean {
  const isFigureOrDate = (shape: CellShape) => shape === "date" || shape === "figure";
  if (cells.some((cell) => isFigureOrDate(cells.length > 1 ? rowShape(cell) : cellShape(cell)))) return true;
  // A cell longer than a table may have is not walked.
  if (cells.length !== 1 || cells[0]!.length > TABLE_LIMITS.maxCellChars) return false;
  const shapes = new Set<CellShape>();
  for (const [word] of cells[0]!.matchAll(/[^\s]+/g)) {
    shapes.add(cellShape(word));
    if (shapes.has("date") && shapes.has("figure")) return true;
  }
  return false;
}
