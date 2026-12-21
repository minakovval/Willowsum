import { normalizeHeaderCell } from "./format.ts";
import { readDate } from "./values.ts";

/**
 * The date written in three columns — the day, the month and the year (BUD-21@PoC FR 27; IMP-06@main-flows FR 1, the
 * role «дата» of a table that prints the date apart). Found by the headers' words, or by the CONTENT alone: three
 * neighbouring columns of whole numbers that read as a calendar date in nearly every row (a day 1–31, a month 1–12, a
 * four-digit year), so a table with headers in any language is read the same. Pure; no value is kept, only columns.
 */

const DAY_WORDS: readonly string[] = ["день", "day", "число", "dia", "tag", "jour"];
const MONTH_WORDS: readonly string[] = ["місяць", "месяц", "month", "mes", "monat", "mois"];
const YEAR_WORDS: readonly string[] = ["рік", "год", "year", "ano", "jahr", "annee"];

/** An integer cell of at most `digits` digits (a trailing «,0» or «.0» of a book's number allowed). */
const integerOf = (cell: string, min: number, max: number, digits: RegExp): number | null => {
  const t = cell.trim();
  if (!digits.test(t)) return null;
  const n = Number(t.replace(/[.,]0+$/, ""));
  return n >= min && n <= max ? n : null;
};
export const dayOf = (c: string): number | null => integerOf(c, 1, 31, /^\d{1,2}(?:[.,]0+)?$/);
export const monthOf = (c: string): number | null => integerOf(c, 1, 12, /^\d{1,2}(?:[.,]0+)?$/);
export const yearOf = (c: string): number | null => integerOf(c, 1000, 9999, /^\d{4}(?:[.,]0+)?$/);

/** The ISO date of a day, a month and a four-digit year, or null when they make no calendar date. */
export function partsDate(day: string, month: string, year: string): string | null {
  const d = dayOf(day);
  const m = monthOf(month);
  const y = yearOf(year);
  if (d === null || m === null || y === null) return null;
  return readDate({ parts: [String(d), String(m), String(y)], separator: ".", time: null }, "dmy");
}

/** Where the three columns of a date were found. */
export interface DateParts {
  /** 1-based columns of the day, the month and the year, in that order. */
  readonly columns: readonly [number, number, number];
  /** Data rows that read as a calendar date from them. */
  readonly rows: number;
  /** By the words of their headers, or by what their cells hold. */
  readonly by: "header" | "content";
}

const hasWord = (header: string | null | undefined, words: readonly string[]): boolean => {
  if (!header) return false;
  const tokens = normalizeHeaderCell(header).split(" ");
  return words.some((w) => tokens.includes(w));
};

/** At least this share of the data rows has the three cells filled, for a content find (a stray triple is no date). */
const MIN_FILLED = 0.5;
/** At least this share of the rows with the three cells filled reads as a calendar date. */
const MIN_READ = 0.95;

const SAMPLE_ROWS = 200;
const WHOLE = /^\d{1,4}(?:[.,]0+)?$/;

const cellsOf = (rows: readonly (readonly string[])[], data: readonly number[], column: number): string[] =>
  data.map((i) => rows[i]![column - 1] ?? "");

/** The rows (of `data`) that read as a date from the day, month and year columns. */
function readRows(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  d: number,
  m: number,
  y: number,
): { read: number; filled: number } {
  let read = 0;
  let filled = 0;
  for (const i of data) {
    const r = rows[i]!;
    const [a, b, c] = [r[d - 1] ?? "", r[m - 1] ?? "", r[y - 1] ?? ""];
    if (a.trim() === "" || b.trim() === "" || c.trim() === "") continue;
    filled += 1;
    if (partsDate(a, b, c) !== null) read += 1;
  }
  return { read, filled };
}

/** The column whose header names a part of the date and at least half of whose filled cells read as that part. */
function byHeader(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  headers: readonly (string | null)[],
  words: readonly string[],
  read: (cell: string) => number | null,
  taken: ReadonlySet<number>,
): number | null {
  for (let i = 0; i < headers.length; i++) {
    const column = i + 1;
    if (taken.has(column) || !hasWord(headers[i], words)) continue;
    const cells = cellsOf(rows, data, column).filter((x) => x.trim() !== "");
    if (cells.length > 0 && cells.filter((x) => read(x) !== null).length * 2 >= cells.length) return column;
  }
  return null;
}

/** Whether a column holds whole numbers only that fit `read` (a stray cell in a hundred is allowed). */
function fits(cells: readonly string[], read: (cell: string) => number | null): number[] | null {
  const filled = cells.filter((c) => c.trim() !== "");
  if (filled.length === 0) return null;
  const values = filled.map(read);
  if (values.filter((v) => v === null).length * 100 > filled.length) return null;
  return values.filter((v): v is number => v !== null);
}

/**
 * The day, month and year columns of the table, or null. By headers first (each named by a word, any positions); else
 * three neighbouring columns by content: day–month–year or year–month–day, each filled in at least half of the rows,
 * read as a calendar date in at least 95 % of the rows that have all three. Several days (a column of 1 is no day) and
 * a month column that never exceeds 12 are required, so a column of small counters is no part of a date.
 */
export function detectDateParts(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  headers: readonly (string | null)[],
  /** The columns (from 1) that may be a part; all when absent (the user's own roles take columns out). */
  allowed?: ReadonlySet<number>,
): DateParts | null {
  if (data.length === 0) return null;
  const taken = new Set<number>();
  const day = byHeader(rows, data, headers, DAY_WORDS, dayOf, taken);
  if (day !== null) taken.add(day);
  const month = byHeader(rows, data, headers, MONTH_WORDS, monthOf, taken);
  if (month !== null) taken.add(month);
  const year = byHeader(rows, data, headers, YEAR_WORDS, yearOf, taken);
  if (day !== null && month !== null && year !== null) {
    const { read } = readRows(rows, data, day, month, year);
    if (read > 0) return { columns: [day, month, year], rows: read, by: "header" };
  }
  const width = Math.max(headers.length, ...data.slice(0, 50).map((i) => rows[i]!.length), 0);
  // A first look at a sample, without a copy of any column: only columns of whole numbers can be a part (a wide table
  // of millions of cells is not scanned column by column in full).
  const head = data.slice(0, SAMPLE_ROWS);
  const whole: boolean[] = [];
  for (let c = 1; c <= width; c++) {
    let filled = 0;
    let numbers = 0;
    for (const i of head) {
      const t = (rows[i]![c - 1] ?? "").trim();
      if (t === "") continue;
      filled += 1;
      if (WHOLE.test(t)) numbers += 1;
    }
    whole[c] = filled >= head.length * MIN_FILLED && numbers * 100 >= filled * 99;
  }
  for (let c = 1; c + 2 <= width; c++) {
    const triple = [c, c + 1, c + 2] as const;
    if (!triple.every((x) => whole[x])) continue;
    if (allowed && !triple.every((x) => allowed.has(x))) continue;
    const cells = triple.map((x) => cellsOf(rows, data, x));
    if (cells.some((col) => col.filter((v) => v.trim() !== "").length < data.length * MIN_FILLED)) continue;
    for (const order of ["dmy", "ymd"] as const) {
      const [d, m, y] = order === "dmy" ? [0, 1, 2] : [2, 1, 0];
      const days = fits(cells[d]!, dayOf);
      const months = fits(cells[m]!, monthOf);
      const years = fits(cells[y]!, yearOf);
      if (!days || !months || !years) continue;
      if (!days.some((v) => v > 12) || new Set(months).size < 2) continue;
      const { read, filled } = readRows(rows, data, triple[d]!, triple[m]!, triple[y]!);
      if (filled > 0 && read >= filled * MIN_READ && filled >= data.length * MIN_FILLED)
        return { columns: [triple[d]!, triple[m]!, triple[y]!], rows: read, by: "content" };
    }
  }
  return null;
}
