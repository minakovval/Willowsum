import { ANALYSIS_LIMITS, headerMatch, notAmountHeader, roleHeaderWord, type Role } from "./analysis.ts";
import { headerCurrency } from "./currency.ts";
import {
  dateCell,
  numberCell,
  readDate,
  readNumber,
  type DateOrder,
  type DecimalSeparator,
} from "./values.ts";

/**
 * A history file of any build (BUD-21@PoC FR 27–29): the empty markers as a class, every source of the row's date
 * (one column, or the day, the month and the year in columns of their own) and every column that can be the amount,
 * each with the rows it reads, and the engine's choice among them by fixed tie-breaks. Pure and deterministic: the
 * same rows give the same variants in the same order.
 */

/** Whole-cell spellings of «no value» (compared in lower case, trimmed): FR 29 and the owner's answer on «TBD». */
const EMPTY_WORDS: ReadonlySet<string> = new Set(["n/a", "na", "н/д", "null", "none", "tbd"]);

/** FR 29: a cell with no letter and no digit («—», «-», «...»), or one whose whole content is a «no value» word. */
export function isEmptyMark(cell: string): boolean {
  const t = cell.trim();
  if (t === "") return false;
  if (!/[\p{L}\p{N}]/u.test(t)) return true;
  return EMPTY_WORDS.has(t.toLocaleLowerCase("uk"));
}

/** FR 29: the data rows (from the 0-based row `from`) with every empty marker read as an empty cell. */
export function blankEmptyMarks(rows: readonly (readonly string[])[], from: number): string[][] {
  return rows.map((r, i) =>
    i < from || !r.some(isEmptyMark) ? [...r] : r.map((c) => (isEmptyMark(c) ? "" : c)),
  );
}

const filled = (row: readonly string[]): number => row.filter((c) => c.trim() !== "").length;

/** The 0-based data rows as the statement engine reads them (at least two filled cells), from `from`. */
export function dataRowIndexes(rows: readonly (readonly string[])[], from: number): number[] {
  const out: number[] = [];
  for (let i = from; i < rows.length; i++) if (filled(rows[i]!) >= 2) out.push(i);
  return out;
}

/** A column as these rules see it: its number (from 1), its header and the role chosen for it. */
export interface SourceColumn {
  readonly column: number;
  readonly header: string | null;
  readonly role: {
    readonly chosen: { readonly value: string };
    readonly evidence: readonly { readonly code: string }[];
  };
}

// ——— The date (FR 27) ———

/** One source of the row's date: one column, or the day, the month and the year (in that order). */
export interface DateSourceVariant {
  readonly columns: readonly number[];
  readonly headers: readonly (string | null)[];
  /** Data rows whose date reads from this source. */
  readonly rows: number;
  /** A few rows as printed and the date they read as. */
  readonly examples: readonly { readonly cells: readonly string[]; readonly reads: string }[];
}

const TIME = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const DAY_WORDS: readonly string[] = ["день", "day", "число"];
const MONTH_WORDS: readonly string[] = ["місяць", "месяц", "month"];
const YEAR_WORDS: readonly string[] = ["рік", "год", "year"];

/** An integer cell of at most `digits` digits (a trailing «,0» or «.0» of a book's number allowed). */
const integerOf = (cell: string, min: number, max: number, digits: RegExp): number | null => {
  const t = cell.trim();
  if (!digits.test(t)) return null;
  const n = Number(t.replace(/[.,]0+$/, ""));
  return n >= min && n <= max ? n : null;
};
const DAY = (c: string) => integerOf(c, 1, 31, /^\d{1,2}(?:[.,]0+)?$/);
const MONTH = (c: string) => integerOf(c, 1, 12, /^\d{1,2}(?:[.,]0+)?$/);
const YEAR = (c: string) => integerOf(c, 1000, 9999, /^\d{4}(?:[.,]0+)?$/);

const clip = (cell: string): string => cell.trim().slice(0, ANALYSIS_LIMITS.exampleChars);

/** The ISO date of a day, a month and a four-digit year, or null when they make no calendar date. */
export function partsDate(day: string, month: string, year: string): string | null {
  const d = DAY(day);
  const m = MONTH(month);
  const y = YEAR(year);
  if (d === null || m === null || y === null) return null;
  return readDate({ parts: [String(d), String(m), String(y)], separator: ".", time: null }, "dmy");
}

/** The date one source gives a row (0-based row of `rows`), or null when it gives none. */
export function sourceDate(
  row: readonly string[],
  columns: readonly number[],
  order: DateOrder | null,
): string | null {
  const cell = (c: number) => row[c - 1] ?? "";
  if (columns.length === 3) return partsDate(cell(columns[0]!), cell(columns[1]!), cell(columns[2]!));
  if (columns.length !== 1 || order === null) return null;
  const d = dateCell(cell(columns[0]!));
  return d ? readDate(d, order) : null;
}

/**
 * FR 27: the order of the date cells when the statement engine found no date column (a column of dates mixed with
 * times or markers): the order that reads the most cells of the data rows; on a tie day-month, then month-day.
 */
export function inferDateOrder(
  rows: readonly (readonly string[])[],
  data: readonly number[],
): DateOrder | null {
  const cells = data.flatMap((i) => rows[i]!.flatMap((c) => (dateCell(c) ? [dateCell(c)!] : [])));
  if (cells.length === 0) return null;
  const orders = (["dmy", "mdy", "ymd"] as const).map((o) => ({
    o,
    n: cells.filter((c) => readDate(c, o) !== null).length,
  }));
  const top = orders.reduce((a, b) => (b.n > a.n ? b : a));
  return top.n > 0 ? top.o : null;
}

/** The column whose header names a part of the date and at least half of whose filled cells read as that part. */
function partColumn(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  columns: readonly SourceColumn[],
  words: readonly string[],
  read: (cell: string) => number | null,
  taken: ReadonlySet<number>,
): number | null {
  for (const c of columns) {
    if (taken.has(c.column) || !c.header || !headerMatch(c.header, words)) continue;
    const cells = data.map((i) => rows[i]![c.column - 1] ?? "").filter((x) => x.trim() !== "");
    if (cells.length === 0) continue;
    if (cells.filter((x) => read(x) !== null).length * 2 >= cells.length) return c.column;
  }
  return null;
}

/**
 * FR 27: every source of the date the file has — each column at least half of whose filled cells are dates or times
 * and that reads a date in some row, and the day, month and year columns (by their headers and cells) — most rows
 * first, then fewer columns, then the leftmost: the first is the engine's choice.
 */
export function dateSources(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  columns: readonly SourceColumn[],
  order: DateOrder | null,
): DateSourceVariant[] {
  const out: DateSourceVariant[] = [];
  const variant = (cols: readonly number[]): DateSourceVariant => {
    const examples: { cells: string[]; reads: string }[] = [];
    let count = 0;
    for (const i of data) {
      const reads = sourceDate(rows[i]!, cols, order);
      if (reads === null) continue;
      count += 1;
      if (examples.length < ANALYSIS_LIMITS.examples)
        examples.push({ cells: cols.map((c) => clip(rows[i]![c - 1] ?? "")), reads });
    }
    return {
      columns: [...cols],
      headers: cols.map((c) => columns.find((x) => x.column === c)?.header ?? null),
      rows: count,
      examples,
    };
  };
  if (order !== null)
    for (const c of columns) {
      const cells = data.map((i) => rows[i]![c.column - 1] ?? "").filter((x) => x.trim() !== "");
      const dated = cells.filter((x) => dateCell(x) !== null || TIME.test(x.trim())).length;
      if (cells.length === 0 || dated * 2 < cells.length || !cells.some((x) => dateCell(x) !== null))
        continue;
      const v = variant([c.column]);
      if (v.rows > 0) out.push(v);
    }
  const taken = new Set(out.map((v) => v.columns[0]!));
  const day = partColumn(rows, data, columns, DAY_WORDS, DAY, taken);
  const month = partColumn(rows, data, columns, MONTH_WORDS, MONTH, taken);
  const year = partColumn(rows, data, columns, YEAR_WORDS, YEAR, taken);
  if (day !== null && month !== null && year !== null && new Set([day, month, year]).size === 3) {
    const v = variant([day, month, year]);
    if (v.rows > 0) out.push(v);
  }
  return out.sort(
    (a, b) =>
      b.rows - a.rows ||
      a.columns.length - b.columns.length ||
      Math.min(...a.columns) - Math.min(...b.columns),
  );
}

// ——— The amount (FR 28) ———

/** One column that can be the amount. */
export interface AmountVariant {
  readonly column: number;
  readonly header: string | null;
  /** Data rows whose amount reads from this column. */
  readonly rows: number;
  /** The ISO 4217 code its header names («Сума, EUR»), or null. */
  readonly currency: string | null;
}

/** Roles a number column is «recognised in» (FR 28: balance, fee, rate, MCC, operation number; the dates too). */
const OTHER_ROLES: readonly Exclude<Role, "ignore">[] = [
  "balance",
  "fee",
  "exchange-rate",
  "mcc",
  "reference",
  "date",
  "value-date",
];
const AMOUNT_ROLES: readonly Exclude<Role, "ignore">[] = ["amount", "original-amount"];
/**
 * Roles a candidate may hold: the money roles the engine gives a number column, and «ignore». A balance, a fee or a
 * rate guessed from the cells alone is no recognition (its header is checked below); an operation number, an MCC, a
 * currency, a date or a column of the user's own is never an amount.
 */
const FREE_ROLES: ReadonlySet<string> = new Set([
  "amount",
  "original-amount",
  "debit",
  "credit",
  "balance",
  "fee",
  "exchange-rate",
  "ignore",
]);

const best = (header: string, roles: readonly Exclude<Role, "ignore">[]): number =>
  Math.max(0, ...roles.map((r) => roleHeaderWord(header, r)?.score ?? 0));

/** FR 28: the header names an amount («Сума», «Amount», «Сума у валюті картки»). */
export const isAmountHeader = (header: string | null): boolean => !!header && best(header, AMOUNT_ROLES) > 0;

/**
 * FR 28: every column that can be the amount — its cells read as numbers (at least half of the filled ones, and in some
 * row) and the engine did not recognise it in another role (its header names a balance, a fee, a rate, a cashback, an
 * MCC or an operation number more than an amount; the user gave it another role; a part of the date) — most rows
 * first, then the one whose header names an amount, then the leftmost: the first is the engine's choice. A table of
 * separate debit and credit columns named so is no question of one amount column: none.
 */
export function amountCandidates(
  rows: readonly (readonly string[])[],
  data: readonly number[],
  columns: readonly SourceColumn[],
  decimal: DecimalSeparator,
  dateColumns: ReadonlySet<number>,
): AmountVariant[] {
  const named = (c: SourceColumn, role: "debit" | "credit") =>
    c.role.chosen.value === role && !!c.header && roleHeaderWord(c.header, role) !== null;
  if (columns.some((c) => named(c, "debit")) && columns.some((c) => named(c, "credit"))) return [];
  const out: (AmountVariant & { named: boolean })[] = [];
  for (const c of columns) {
    if (dateColumns.has(c.column)) continue;
    const role = c.role.chosen.value;
    if (c.role.evidence.some((e) => e.code === "user-choice") && role !== "amount") continue;
    if (!FREE_ROLES.has(role)) continue;
    if (c.header && (notAmountHeader(c.header) || best(c.header, OTHER_ROLES) > best(c.header, AMOUNT_ROLES)))
      continue;
    const cells = data.map((i) => rows[i]![c.column - 1] ?? "").filter((x) => x.trim() !== "");
    const reads = cells.filter((x) => {
      const n = numberCell(x);
      return n !== null && readNumber(n, decimal) !== null;
    }).length;
    if (reads === 0 || reads * 2 < cells.length) continue;
    out.push({
      column: c.column,
      header: c.header,
      rows: reads,
      currency: c.header ? headerCurrency(c.header) : null,
      named: isAmountHeader(c.header),
    });
  }
  return out
    .sort((a, b) => b.rows - a.rows || Number(b.named) - Number(a.named) || a.column - b.column)
    .map((v) => ({ column: v.column, header: v.header, rows: v.rows, currency: v.currency }));
}
