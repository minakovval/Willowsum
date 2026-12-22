import { currencyInfo, isCurrencyCode } from "@willowsum/domain-kernel";
import { ANALYSIS_LIMITS, type Role, type StatementAnalysis } from "./analysis.ts";
import type { StatementEvents } from "./events.ts";
import {
  dateCell,
  isAmbiguousInteger,
  numberCell,
  readDate,
  readNumber,
  takesThreeDecimals,
  type DateOrder,
  type DecimalSeparator,
  type NumberCell,
} from "./values.ts";

/**
 * What the engine does not decide alone (IMP-05@PoC FR 7, FR 8, AC6, AC7): «потребує уточнення».
 * - An amount like «1.234» or «12,345» with no evidence in the file — no cell that only one decimal separator reads
 *   (the number decision is not flagged as assumed), no balance chain through the row, no currency rule — gets both
 *   readings (1,234 and 1 234). A reading with more decimals than the currency has is rejected (`readingFits`): when
 *   only one reading fits, the currency has settled it.
 * - #2318: decimals count by value, so «13.300» EUR may be 13,30: see `zeroTails`.
 * - An order of day and month that nothing settles (the date decision is flagged «порядок дати припущено») is one
 *   question for the file, with both readings of an example.
 * Remembering the answer and «застосувати до файлу» come with the batch's decisions (IMP-05 FR 10, import-sessions).
 */
export interface AmountReading {
  readonly decimal: DecimalSeparator;
  /** Decimal text: «1.234» or «1234». */
  readonly value: string;
}

export interface AmountClarification {
  readonly kind: "amount";
  readonly row: number;
  /** The cell as printed, cut to `ANALYSIS_LIMITS.exampleChars`. */
  readonly cell: string;
  readonly readings: readonly AmountReading[];
}

export interface DateOrderClarification {
  readonly kind: "date-order";
  /** Rows whose date reads differently under the two orders. */
  readonly rows: number;
  readonly example: {
    readonly cell: string;
    readonly readings: readonly { order: DateOrder; value: string }[];
  };
}

export type Clarification = AmountClarification | DateOrderClarification;

/** A reading the currency allows (FR 7, AC7): no more decimals than it has; any reading when it is not known. */
export function readingFits(value: string, currency: string | null): boolean {
  if (currency === null || !isCurrencyCode(currency)) return true;
  const scale = value.includes(".") ? value.length - value.indexOf(".") - 1 : 0;
  return scale <= currencyInfo(currency).minorUnits;
}

const clip = (cell: string): string => {
  const t = cell.trim();
  return t.length > ANALYSIS_LIMITS.exampleChars ? `${t.slice(0, ANALYSIS_LIMITS.exampleChars - 1)}…` : t;
};

/** «13.300»: one mark and three digits after it — never «950» or «1.234.000». */
const THREE_AFTER_MARK = /^[^.,]*[.,]\d{3}$/;

type Sources = ReadonlyMap<number, { readonly index: number; readonly column: number }> | null;

const columnOf = (analysis: StatementAnalysis, role: Role): number =>
  analysis.columns.find((c) => c.role.chosen.value === role)?.column ?? 0;

/** The amount cells of an event's row; in the wide format (IMP-15 FR 7) the one cell it was read from. */
function amountCells(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  row: number,
  sources: Sources,
): string[] {
  const source = sources?.get(row);
  if (sources && !source) return [];
  const cells = rows[source ? source.index : row - 1] ?? [];
  const columns = source
    ? [source.column + 1]
    : (["amount", "debit", "credit"] as const).map((r) => columnOf(analysis, r)).filter((c) => c > 0);
  return columns.map((c) => cells[c - 1] ?? "");
}

const numbersAssumed = (analysis: StatementAnalysis): boolean =>
  analysis.numbers?.flags.some((f) => f === "ambiguous-integer" || f === "decimal-assumed") ?? false;

/** `value` in the currency's decimals where only zeros are cut off (never rounded), else null. */
function withoutZeroTail(value: string, units: number): string | null {
  const dot = value.indexOf(".");
  if (dot < 0) return value;
  const end = dot + 1 + units;
  return /^0*$/.test(value.slice(end)) ? value.slice(0, end) : null;
}

/** Decimals of a known currency that prints fractions, but fewer than three; else null (#2318 changes nothing). */
function shortUnits(currency: string | null): number | null {
  if (currency === null || !isCurrencyCode(currency)) return null;
  const units = currencyInfo(currency).minorUnits;
  return units > 0 && units < 3 ? units : null;
}

const markOf = (n: NumberCell): DecimalSeparator => (n.body.includes(".") ? "." : ",");

/**
 * #2318: some banks print three decimals where the last is always zero — «13.300» is 13,30 EUR. Both readings of such a
 * cell, the fraction in the currency's decimals; null where it is no such cell. Only in a file whose decimal mark is
 * assumed and whose every amount, debit and credit cell prints three digits after the mark. One amount of the same
 * currency and mark that can only be a thousand («156.965») proves the mark for the file.
 */
function zeroTails(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
  sources: Sources,
): (n: NumberCell, currency: string | null) => AmountReading[] | null {
  if (!numbersAssumed(analysis)) return () => null;
  const proven = new Set<string>();
  for (const e of statement.events) {
    const units = shortUnits(e.currency);
    for (const cell of amountCells(rows, analysis, e.row, sources)) {
      if (cell.trim() === "") continue;
      const n = numberCell(cell);
      if (!n || !THREE_AFTER_MARK.test(n.body)) return () => null;
      if (units === null || !isAmbiguousInteger(n)) continue;
      const fraction = readNumber(n, markOf(n))?.value;
      if (fraction !== undefined && withoutZeroTail(fraction, units) === null)
        proven.add(`${e.currency} ${markOf(n)}`);
    }
  }
  return (n, currency) => {
    const units = shortUnits(currency);
    if (units === null || !isAmbiguousInteger(n) || !/[1-9]/.test(n.body)) return null;
    if (proven.has(`${currency} ${markOf(n)}`)) return null;
    const readings = (["," as const, "." as const] as const).map((decimal) => {
      const value = readNumber(n, decimal)?.value;
      if (value === undefined) return null;
      return { decimal, value: decimal === markOf(n) ? withoutZeroTail(value, units) : value };
    });
    return readings.every((r): r is AmountReading => r !== null && r.value !== null) ? readings : null;
  };
}

/**
 * #2318, as #2278: a fee that may be 0,50 or 500 is not taken — no question covers a fee. A file with rows of a
 * three-decimal currency keeps the fee rule of #2278 (`settleAmountDecimal`).
 */
export function withoutZeroTailFees(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
): StatementEvents {
  const fee = columnOf(analysis, "fee");
  if (fee === 0 || statement.events.some((e) => e.currency !== null && takesThreeDecimals(e.currency)))
    return statement;
  const readings = zeroTails(rows, analysis, statement, null);
  return {
    ...statement,
    events: statement.events.map((e) => {
      const n = numberCell(rows[e.row - 1]?.[fee - 1] ?? "");
      if (!n || !readings(n, e.currency)) return e;
      return { ...e, fee: null, flags: [...new Set([...e.flags, "fee-unreadable" as const])].sort() };
    }),
  };
}

export function clarifications(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
  chainRows: ReadonlySet<number>,
  /** IMP-15 FR 7: the wide format's events — their number is not their file row; each was read from one cell. */
  sources: ReadonlyMap<number, { readonly index: number; readonly column: number }> | null = null,
): Clarification[] {
  const column = (role: Role): number => columnOf(analysis, role);
  const out: Clarification[] = [];
  if (numbersAssumed(analysis)) {
    const zeroTail = zeroTails(rows, analysis, statement, sources);
    // #2318: a chain over balances printed the same way («986.700») holds under both readings and settles nothing.
    const balance = column("balance");
    const balancesSettle = statement.events.some((e) => {
      const n = balance > 0 ? numberCell(rows[e.row - 1]?.[balance - 1] ?? "") : null;
      return n !== null && !THREE_AFTER_MARK.test(n.body);
    });
    for (const e of statement.events) {
      for (const cell of amountCells(rows, analysis, e.row, sources)) {
        const n = numberCell(cell);
        if (!n || !isAmbiguousInteger(n)) continue;
        const tailed = zeroTail(n, e.currency);
        if (chainRows.has(e.row) && (tailed === null || balancesSettle)) continue;
        const readings =
          tailed ??
          (["," as const, "." as const] as const)
            .map((decimal) => ({ decimal, value: readNumber(n, decimal)?.value ?? null }))
            .filter((r): r is AmountReading => r.value !== null && readingFits(r.value, e.currency));
        if (readings.length === 2) out.push({ kind: "amount", row: e.row, cell: clip(cell), readings });
      }
    }
  }
  if (analysis.dates?.flags.includes("date-order-assumed")) {
    const c = column("date");
    const both = statement.events.flatMap((e) => {
      const text = (rows[sources?.get(e.row)?.index ?? e.row - 1] ?? [])[c - 1] ?? "";
      const d = c > 0 ? dateCell(text) : null;
      const dmy = d && readDate(d, "dmy");
      const mdy = d && readDate(d, "mdy");
      return dmy && mdy && dmy !== mdy ? [{ text, dmy, mdy }] : [];
    });
    if (both.length > 0)
      out.push({
        kind: "date-order",
        rows: both.length,
        example: {
          cell: clip(both[0]!.text),
          readings: [
            { order: "dmy", value: both[0]!.dmy },
            { order: "mdy", value: both[0]!.mdy },
          ],
        },
      });
  }
  return out;
}
