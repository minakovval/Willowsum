// What a cell of a date, amount or balance column means (ENG-02 FR 8, FR 9), before any reader sees it. No language
// word: the «no value» marks are the fixed list of the requirement.
import { stripInvisible } from "../text/clean.ts";
import { cellShape, MAX_SHAPED_CHARS, type CellShape } from "./shape.ts";

/** ENG-02 FR 9: in a date, amount or balance column these mean «no value», never zero. In a description they are text. */
export const NO_VALUE_MARKS: ReadonlySet<string> = new Set(["-", "—", "x", "na", "n/a", "null"]);

export function isNoValue(cell: string): boolean {
  if (cell.length > MAX_SHAPED_CHARS) return false;
  const seen = stripInvisible(cell).trim().toLowerCase();
  return seen === "" || NO_VALUE_MARKS.has(seen);
}

export const valueShape = (cell: string): CellShape => (isNoValue(cell) ? "empty" : cellShape(cell));

/** The number of cells up to the last one that is not blank. */
export function extentOf(cells: readonly string[]): number {
  let length = cells.length;
  while (length > 0 && cells[length - 1]!.trim() === "") length--;
  return length;
}

// Every part is optional and at most one character, so there is nothing to backtrack over.
const SHORT_INTEGER = /^\(?\s?[+\-−]?\s?\p{Sc}?\s?[+\-−]?\d{1,3}$/u;
const THREE_DIGITS = /^\d{3}(?!\d)/;

/** ENG-02 FR 8: `-1` followed by `200.00` may be one amount that an unquoted thousands comma cut in two. */
export function looksCutAt(cells: readonly string[], column: number): boolean {
  const amount = (cells[column] ?? "").trim();
  return (
    amount.length <= 8 && SHORT_INTEGER.test(amount) && THREE_DIGITS.test((cells[column + 1] ?? "").trim())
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

/**
 * Whether a record outside every table may be a lost row: a cell is a date or a figure, or the record is one cell (a
 * line that was not split) holding both.
 */
export function looksLikeData(cells: readonly string[]): boolean {
  const isFigureOrDate = (shape: CellShape) => shape === "date" || shape === "figure";
  if (cells.some((cell) => isFigureOrDate(cellShape(cell)))) return true;
  if (cells.length !== 1) return false;
  const shapes = new Set<CellShape>();
  for (const [word] of cells[0]!.matchAll(/[^\s]+/g)) shapes.add(cellShape(word));
  return shapes.has("date") && shapes.has("figure");
}
