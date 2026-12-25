import {
  ANALYSIS_LIMITS,
  isDateHeader,
  notAmountHeader,
  roleHeaderWord,
  type Role,
  holdsWordsOnly,
} from "./analysis.ts";
import { headerCurrency } from "./currency.ts";
import { detectDateParts, partsDate } from "./date-parts.ts";
import {
  columnDateTest,
  dateCell,
  isCompactDateColumn,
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

const MARK_CHARS = 8;

/** FR 29: a cell with no letter and no digit («—», «-», «...»), or one whose whole content is a «no value» word. */
export function isEmptyMark(cell: string): boolean {
  const t = cell.trim();
  if (t === "") return false;
  // A currency sign («€», «₴») is a value (IMP-02 FR 9), not a mark.
  // A long run of signs is a text (a line of backslashes), not a mark.
  if (!/[\p{L}\p{N}\p{Sc}]/u.test(t)) return t.length <= MARK_CHARS;
  return EMPTY_WORDS.has(t.toLocaleLowerCase("uk"));
}

/** FR 29: the data rows (from the 0-based row `from`) with every empty marker read as an empty cell. */
export function blankEmptyMarks(rows: readonly (readonly string[])[], from: number): (readonly string[])[] {
  // A row without a mark is the same row (a table of millions of cells is not copied).
  return rows.map((r, i) => (i < from || !r.some(isEmptyMark) ? r : r.map((c) => (isEmptyMark(c) ? "" : c))));
}

/**
 * #2287: the rows with the cells of the given columns (from 1) that a sheet cut to «####» kept as printed: such a cell
 * held a sum, so it is no empty mark there. `printed` — the same rows before the marks were blanked.
 */
export function withCutSums(
  rows: readonly (readonly string[])[],
  printed: readonly (readonly string[])[],
  columns: readonly number[],
): readonly (readonly string[])[] {
  const cut = (i: number, c: number) => /^#{2,}$/.test((printed[i]?.[c - 1] ?? "").trim());
  return rows.map((r, i) =>
    columns.some((c) => cut(i, c))
      ? r.map((x, j) => (columns.includes(j + 1) && cut(i, j + 1) ? printed[i]![j]! : x))
      : r,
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

export { partsDate };

const clip = (cell: string): string => cell.trim().slice(0, ANALYSIS_LIMITS.exampleChars);

/** The date one source gives a row (0-based row of `rows`), or null when it gives none. */
export function sourceDate(
  row: readonly string[],
  columns: readonly number[],
  order: DateOrder | null,
): string | null {
  const cell = (c: number) => row[c - 1] ?? "";
  if (columns.length === 3) return partsDate(cell(columns[0]!), cell(columns[1]!), cell(columns[2]!));
  if (columns.length !== 1 || order === null) return null;
  // A source is a column of dates, so «20260301» in it is one (`dateSources` offers such a column only as a whole).
  const d = dateCell(cell(columns[0]!), { compact: true });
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
      const compact = isCompactDateColumn(cells);
      const isDate = columnDateTest(
        data.map((i) => rows[i]![c.column - 1] ?? ""),
        { compact, dateHeader: c.header !== null && isDateHeader(c.header) },
      );
      const dated = cells.filter((x) => isDate(x) || TIME.test(x.trim())).length;
      if (cells.length === 0 || dated * 2 < cells.length || !cells.some(isDate)) continue;
      const v = variant([c.column]);
      if (v.rows > 0) out.push(v);
    }
  // The day, month and year in columns of their own: by the words of the headers, or by what the cells hold.
  const headers: (string | null)[] = [];
  for (const c of columns) headers[c.column - 1] = c.header;
  const parts = detectDateParts(rows, data, headers, new Set(columns.map((c) => c.column)));
  if (
    parts !== null &&
    new Set([...parts.columns, ...out.map((v) => v.columns[0]!)]).size === 3 + out.length
  ) {
    const v = variant(parts.columns);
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
  /** The charge beside a purchase (BUD-21@PoC FR 28): rows printing words there do not make it a column of words. */
  charge?: number,
): AmountVariant[] {
  // A pair known by its headers or by its cells (`pairs.ts`).
  const named = (c: SourceColumn, role: "debit" | "credit") =>
    c.role.chosen.value === role &&
    (c.role.evidence.some((e) => e.code === "debit-credit-columns") ||
      (!!c.header && roleHeaderWord(c.header, role) !== null));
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
    const counted = c.column === charge ? cells.filter((x) => !holdsWordsOnly(x)).length : cells.length;
    if (reads === 0 || reads * 2 < counted) continue;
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
