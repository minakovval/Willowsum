import type { Role, StatementAnalysis } from "./analysis.ts";
import { amountMark, recognizeCurrency } from "./currency.ts";
import { labelOf } from "./figure-labels.ts";
import {
  dateCell,
  isShortNamedDate,
  numberCell,
  readDate,
  readNumber,
  type DateOrder,
  type DecimalSeparator,
} from "./values.ts";

/**
 * The statement's own control figures (IMP-05@PoC FR 1): the opening and the closing balance, the totals of debits
 * and of credits (a labelled row, or a «Разом» row read in the debit and credit columns), the count of operations and
 * the period — as the statement declares them, read from its labelled rows before, inside or after the table. A row
 * that holds a figure is not an operation: its 0-based index is in `exclude` (`readEvents` leaves it out). Amounts are
 * decimal text (never a float); debit and credit totals are kept without their sign. Pure and deterministic.
 */
export interface DeclaredFigures {
  readonly opening: string | null;
  readonly closing: string | null;
  readonly debitTotal: string | null;
  readonly creditTotal: string | null;
  readonly operations: number | null;
  readonly period: { readonly from: string; readonly to: string } | null;
  /** The currency printed with a figure («1 000,00 EUR»), when one is. */
  readonly currency: string | null;
  /** The rows of the file holding figures, from 1. */
  readonly rows: readonly number[];
}

const DATE_IN_TEXT = /\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/g;

export function readFigures(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  analysis: StatementAnalysis,
  preambleLines: ReadonlySet<number> = new Set(),
): { readonly figures: DeclaredFigures; readonly exclude: ReadonlySet<number> } {
  const column = (role: Role): number =>
    analysis.columns.find((c) => c.role.chosen.value === role)?.column ?? 0;
  const decimal: DecimalSeparator = analysis.numbers?.chosen.value.decimalSeparator ?? ",";
  const order: DateOrder | null = analysis.dates?.chosen.value.order ?? null;
  const from = headerRow === null ? firstRow : headerRow + 1;
  const amountIn = (cell: string): string | null => {
    const n = numberCell(cell);
    return n ? (readNumber(n, decimal)?.value ?? null) : null;
  };
  /** A total of amounts: read as the amounts are where the balances proved their own decimal mark (#2278). */
  const totalIn = (cell: string): string | null => {
    const n = numberCell(cell);
    const other = analysis.amountDecimal;
    return n && other !== undefined && n.body.includes(other) && !n.body.includes(decimal)
      ? (readNumber(n, other)?.value ?? null)
      : amountIn(cell);
  };
  const dateIn = (text: string): string | null => {
    const d = dateCell(text);
    if (!d) return null;
    return readDate(d, d.parts[0].length === 4 ? "ymd" : (order ?? "dmy"));
  };
  // «5 May 10» in a text is no sign of an operation: a two-digit year beside a month name counts in a date column only.
  const dateColumns = new Set([column("date"), column("value-date")]);
  const datesRow = (cell: string, i: number): boolean => {
    const d = dateCell(cell);
    return dateIn(cell) !== null && d !== null && (!isShortNamedDate(d) || dateColumns.has(i + 1));
  };
  const found: { -readonly [K in keyof DeclaredFigures]: DeclaredFigures[K] } = {
    opening: null,
    closing: null,
    debitTotal: null,
    creditTotal: null,
    operations: null,
    period: null,
    currency: null,
    rows: [],
  };
  const figureRows: number[] = [];
  const exclude = new Set<number>();
  const abs = (value: string | null) => (value === null ? null : value.replace(/^-/, ""));

  for (let i = firstRow; i < rows.length; i++) {
    if (i === headerRow) continue;
    const row = rows[i]!;
    // A figure's label is the first filled cell of its row; inside or after the table, a row with a date cell is an
    // operation, never a figure (the columns are not known yet: the table is analysed without the figures' rows).
    const at = row.findIndex((cell) => cell.trim() !== "");
    if (at < 0 || labelOf(row[at]!) === null) continue;
    // A figure line of the block above a second table's header (`preambleFigures`) is read as the preamble's.
    if (i >= from && !preambleLines.has(i) && row.some((cell, c) => datesRow(cell.trim(), c))) continue;
    const { kind, rest } = labelOf(row[at]!)!;
    const after = [rest, ...row.slice(at + 1)].map((c) => c.trim()).filter((c) => c !== "");
    const amountOf = kind === "debit-total" || kind === "credit-total" ? totalIn : amountIn;
    const firstAmount = after.map(amountOf).find((v) => v !== null) ?? null;
    const markCell = after.find((c) => amountOf(c) !== null);
    let used = false;
    if (kind === "opening" || kind === "closing") {
      if (firstAmount !== null && found[kind] === null) {
        found[kind] = firstAmount;
        used = true;
      }
    } else if (kind === "debit-total" || kind === "credit-total") {
      const key = kind === "debit-total" ? "debitTotal" : "creditTotal";
      if (firstAmount !== null && found[key] === null) {
        found[key] = abs(firstAmount);
        used = true;
      }
    } else if (kind === "operations") {
      const n = after.find((c) => /^\d{1,7}$/.test(c));
      if (n !== undefined && found.operations === null) {
        found.operations = Number(n);
        used = true;
      }
    } else if (kind === "period") {
      const dates = (after.join(" ").match(DATE_IN_TEXT) ?? []).map(dateIn).filter((d) => d !== null);
      if (dates.length >= 2 && found.period === null) {
        found.period = { from: dates[0]!, to: dates[1]! };
        used = true;
      }
    } else {
      // «Разом»: the debit and the credit columns of the row.
      const debit = column("debit");
      const credit = column("credit");
      if (debit > 0 && credit > 0) {
        const d = abs(totalIn(row[debit - 1] ?? ""));
        const c = abs(totalIn(row[credit - 1] ?? ""));
        if (d !== null && found.debitTotal === null) found.debitTotal = d;
        if (c !== null && found.creditTotal === null) found.creditTotal = c;
        used = d !== null || c !== null;
      }
    }
    if (!used) continue;
    exclude.add(i);
    figureRows.push(i + 1);
    const mark = markCell ? amountMark(markCell) : null;
    const code = mark ? recognizeCurrency(mark) : null;
    if (found.currency === null && code?.status === "code") found.currency = code.code;
  }
  return { figures: { ...found, rows: figureRows }, exclude };
}
