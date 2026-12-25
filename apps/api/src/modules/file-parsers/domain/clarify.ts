import { currencyInfo, Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import { ANALYSIS_LIMITS, type Role, type StatementAnalysis } from "./analysis.ts";
import { checkControls } from "./checks.ts";
import type { StatementEvent, StatementEvents } from "./events.ts";
import { feesTaken } from "./fees.ts";
import type { DeclaredFigures } from "./figures.ts";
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

/**
 * The cells an event's amount is read from: the operation's amount where the row took it (#2391), else the amount, debit
 * and credit columns; in the wide format (IMP-15 FR 7) the one cell it was read from.
 */
function amountCells(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  event: StatementEvent,
  sources: Sources,
): string[] {
  const { row } = event;
  const source = sources?.get(row);
  if (sources && !source) return [];
  const cells = rows[source ? source.index : row - 1] ?? [];
  const roles = event.amountFromOperation
    ? (["original-amount"] as const)
    : (["amount", "debit", "credit"] as const);
  const columns = source ? [source.column + 1] : roles.map((r) => columnOf(analysis, r)).filter((c) => c > 0);
  return columns.map((c) => cells[c - 1] ?? "");
}

const numbersAssumed = (analysis: StatementAnalysis): boolean =>
  analysis.numbers?.flags.some((f) => f === "ambiguous-integer" || f === "decimal-assumed") ?? false;

/** `value` in the currency's decimals where only zeros are cut off (never rounded), else null. */
function withoutZeroTail(value: string, units: number): string | null {
  const dot = value.indexOf(".");
  if (dot < 0) return value;
  const end = dot + 1 + units;
  return /^0*$/.test(value.slice(end)) ? value.slice(0, units === 0 ? dot : end) : null;
}

/**
 * `shortUnits` of a row; one with no currency yet (the review lends its account's later) may be in a currency of two
 * decimals: the balances alone never take the question off «13,300» (IMP-05 FR 7).
 */
const tailUnits = (currency: string | null): number | null => (currency === null ? 2 : shortUnits(currency));

/** Decimals of a known currency that prints fractions, but fewer than three; else null (#2318 changes nothing). */
function shortUnits(currency: string | null): number | null {
  if (currency === null || !isCurrencyCode(currency)) return null;
  const units = currencyInfo(currency).minorUnits;
  return units > 0 && units < 3 ? units : null;
}

/** A zero is the same number under every mark, so its form proves nothing. */
const isZeroCell = (n: NumberCell): boolean => !/[1-9]/.test(n.body);

const markOf = (n: NumberCell): DecimalSeparator => (n.body.includes(".") ? "." : ",");

/**
 * #2318: some banks print three decimals where the last is always zero — «13.300» is 13,30 EUR. Both readings of such a
 * cell, the fraction in the currency's decimals; null where it is no such cell. Only in a file whose decimal mark is
 * assumed. A zero, a cell that is no number and another currency's amount prove nothing. What proves the mark for a
 * currency:
 * - an amount that can only be a thousand («156.965»), where the engine reads it so (it reads «13,300» as a fraction:
 *   that is asked);
 * - an amount that prints no three digits after a mark («950»);
 * - a row the balance chain confirms whose own balance is not zero and printed otherwise («986700»): the chain then
 *   holds under this reading and not under the other. Balances of the same form («986.700») and a zero hold under both.
 *
 * #2391: what a row read from the operation's amount proves holds for such rows only — another column never takes the
 * question off a row of the amount column.
 */
function zeroTails(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
  sources: Sources,
  chainRows: ReadonlySet<number>,
): (n: NumberCell, currency: string | null, fromOperation?: boolean) => AmountReading[] | null {
  if (!numbersAssumed(analysis)) return () => null;
  const chosen = analysis.numbers?.chosen.value.decimalSeparator;
  // The wide format (`sources`) has no balance per event.
  const balance = sources ? 0 : columnOf(analysis, "balance");
  const settles = (row: number): boolean => {
    const n = balance > 0 ? numberCell(rows[row - 1]?.[balance - 1] ?? "") : null;
    return chainRows.has(row) && n !== null && !isZeroCell(n) && !THREE_AFTER_MARK.test(n.body);
  };
  const proven = new Set<string>();
  const provenByOperation = new Set<string>();
  for (const e of statement.events) {
    const marks = e.amountFromOperation ? provenByOperation : proven;
    const units = tailUnits(e.currency);
    for (const cell of amountCells(rows, analysis, e, sources)) {
      const n = numberCell(cell);
      if (!n || isZeroCell(n)) continue;
      if (!THREE_AFTER_MARK.test(n.body)) {
        marks.add(`${e.currency} .`).add(`${e.currency} ,`);
        continue;
      }
      if (units === null || !isAmbiguousInteger(n)) continue;
      const fraction = readNumber(n, markOf(n))?.value;
      const thousand =
        e.currency !== null &&
        fraction !== undefined &&
        withoutZeroTail(fraction, units) === null &&
        chosen !== markOf(n);
      if (thousand || settles(e.row)) marks.add(`${e.currency} ${markOf(n)}`);
    }
  }
  return (n, currency, fromOperation = false) => {
    const units = tailUnits(currency);
    if (units === null || !isAmbiguousInteger(n) || isZeroCell(n)) return null;
    const mark = `${currency} ${markOf(n)}`;
    // #2446: the card's column proves a row read from the operation's amount only where both are written alike.
    const byCard = !fromOperation || statement.operationAsCard === true;
    if ((byCard && proven.has(mark)) || (fromOperation && provenByOperation.has(mark))) return null;
    const readings = (["," as const, "." as const] as const).map((decimal) => {
      const value = readNumber(n, decimal)?.value;
      if (value === undefined) return null;
      const tail = decimal === markOf(n) ? withoutZeroTail(value, units) : value;
      // Without a currency the reading stays as printed: which decimals it has is not known yet.
      return { decimal, value: tail !== null && currency === null ? value : tail };
    });
    return readings.every((r): r is AmountReading => r !== null && r.value !== null) ? readings : null;
  };
}

/** The other reading of a cell whose one `mark` may be either; null where `value` was not read from it that way. */
function otherReading(value: string, cell: string, mark: DecimalSeparator): string | null {
  const n = numberCell(cell);
  if (!n || isZeroCell(n) || !isAmbiguousInteger(n) || markOf(n) !== mark) return null;
  const [a, b] = (["," as const, "." as const] as const).map((d) => readNumber(n, d)?.value);
  if (a === undefined || b === undefined) return null;
  const size = new Decimal(value).abs();
  const other = size.eq(new Decimal(a).abs()) ? b : size.eq(new Decimal(b).abs()) ? a : null;
  if (other === null) return null;
  // The sign stays the event's: a debit column or a card's debt may have turned it.
  const unsigned = new Decimal(other).abs().toFixed();
  return value.startsWith("-") ? `-${unsigned}` : unsigned;
}

/**
 * #2378: a balance chain may hold under both readings of «0.500» (rows printed the other way round). It proves the
 * reading taken only where, with every cell of that mark read the other way, it confirms fewer rows of the currency.
 * These are the rows of the mark it proves nothing of. At most twelve passes of the checks: linear in the rows.
 */
export function unprovenChainRows(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  figures: DeclaredFigures,
  statement: StatementEvents,
  chainRows: ReadonlySet<number>,
): ReadonlySet<number> {
  const unproven = new Set<number>();
  if (!numbersAssumed(analysis)) return unproven;
  const balance = columnOf(analysis, "balance");
  const fee = columnOf(analysis, "fee");
  const perCurrency = (confirmed: ReadonlySet<number>): Map<string | null, number> => {
    const count = new Map<string | null, number>();
    for (const e of statement.events)
      if (confirmed.has(e.row)) count.set(e.currency, (count.get(e.currency) ?? 0) + 1);
    return count;
  };
  const taken = perCurrency(chainRows);
  // The declared opening balance has no cell here: it may be either reading too.
  const { opening } = figures;
  const openings =
    opening === null
      ? [null]
      : [opening, new Decimal(opening).times(1000).toFixed(), new Decimal(opening).div(1000).toFixed()];
  for (const mark of ["," as const, "." as const] as const) {
    const flipped: StatementEvent[] = [];
    const events = statement.events.map((e) => {
      const cells = amountCells(rows, analysis, e, null);
      const other = (value: string, column: number) =>
        column > 0 ? otherReading(value, rows[e.row - 1]?.[column - 1] ?? "", mark) : null;
      let changed = false;
      const legs = e.legs.map((leg) => {
        for (const cell of cells) {
          const amount = otherReading(leg.amount, cell, mark);
          if (amount === null) continue;
          changed = true;
          return { ...leg, amount };
        }
        return leg;
      });
      // Only where `zeroTails` takes the chain's word: a currency that prints fewer than three decimals.
      if (changed && tailUnits(e.currency) !== null) flipped.push(e);
      const otherBalance = e.balance === null ? null : other(e.balance, balance);
      const otherFee = e.fee ? other(e.fee.amount, fee) : null;
      return {
        ...e,
        legs,
        balance: otherBalance ?? e.balance,
        fee: e.fee && otherFee !== null ? { ...e.fee, amount: otherFee } : e.fee,
      };
    });
    if (flipped.length === 0) continue;
    const read = { ...statement, events };
    // The fee basis was told under the reading taken: the other one may hold with the fees in the amounts or beside them.
    const bases = events.some((e) => e.fee) ? [read, feesTaken(read)] : [read];
    const counts = openings.flatMap((o) =>
      bases.map((basis) => perCurrency(checkControls({ ...figures, opening: o }, basis).chainRows)),
    );
    // Every row of the mark: without a doubtful fee the review's chain may confirm others than `chainRows`.
    for (const e of flipped)
      if (counts.some((c) => (c.get(e.currency) ?? 0) >= (taken.get(e.currency) ?? 0))) unproven.add(e.row);
  }
  return unproven;
}

/**
 * #2318, as #2278: a fee that may be 0,50 or 500 is not taken — no question covers a fee. Where the file proves the mark
 * (see `zeroTails`), the fee is taken as read. In a file with rows of a three-decimal currency the fee stays as read
 * (#2278), but the row is flagged and so never written with it.
 */
export function withoutZeroTailFees(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
  chainRows: ReadonlySet<number>,
): StatementEvents {
  const fee = columnOf(analysis, "fee");
  if (fee === 0) return statement;
  const threeDecimals = statement.events.some((e) => e.currency !== null && takesThreeDecimals(e.currency));
  const readings = zeroTails(rows, analysis, statement, null, chainRows);
  return {
    ...statement,
    events: statement.events.map((e) => {
      const n = numberCell(rows[e.row - 1]?.[fee - 1] ?? "");
      if (!n || !readings(n, e.currency)) return e;
      return {
        ...e,
        fee: threeDecimals ? e.fee : null,
        flags: [...new Set([...e.flags, "fee-unreadable" as const])].sort(),
      };
    }),
  };
}

/** #2471: both readings of an operation's cell whose mark is in doubt, the fraction in the currency's decimals. */
function doubtReadings(
  cell: string,
  currency: string | null,
  doubt: readonly DecimalSeparator[],
): AmountReading[] | null {
  const n = numberCell(cell);
  if (!n || isZeroCell(n) || !isAmbiguousInteger(n) || !doubt.includes(markOf(n))) return null;
  // Proofs that disagree also leave a yen's «-8.000» two readings: -8000 and -8.
  const whole = currency !== null && isCurrencyCode(currency) && currencyInfo(currency).minorUnits === 0;
  const units = whole && doubt.length === 2 ? 0 : shortUnits(currency);
  const readings = (["," as const, "." as const] as const).flatMap((decimal) => {
    const read = readNumber(n, decimal)?.value;
    const value =
      read !== undefined && units !== null && decimal === markOf(n) ? withoutZeroTail(read, units) : read;
    return value != null && readingFits(value, currency) ? [{ decimal, value }] : [];
  });
  return readings.length === 2 ? readings : null;
}

/**
 * #2471: a doubtful cell the currency's decimals leave one reading of («-8.123» EUR) has no two readings to ask about.
 * Its amount is kept as printed, with the fraction the currency cannot hold, so the apply refuses the row (`too-precise`)
 * and never writes the thousands in silence. Not a row the balances confirm (`confirmed`). A currency without fractions
 * tells so itself, unless the column's proofs disagree (both marks in doubt).
 */
export function withoutDoubtfulThousands(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  statement: StatementEvents,
  confirmed: ReadonlySet<number>,
): StatementEvents {
  const doubt = statement.operationDoubt;
  if (doubt === undefined || numbersAssumed(analysis)) return statement;
  return {
    ...statement,
    events: statement.events.map((e) => {
      const [main, ...others] = e.legs;
      if (!e.amountFromOperation || !main || confirmed.has(e.row) || !isCurrencyCode(e.currency ?? ""))
        return e;
      const cell = amountCells(rows, analysis, e, null)[0] ?? "";
      const n = numberCell(cell);
      if (!n || isZeroCell(n) || !isAmbiguousInteger(n) || !doubt.includes(markOf(n))) return e;
      if (doubtReadings(cell, e.currency, doubt)) return e;
      const units = currencyInfo(e.currency!).minorUnits;
      const fraction = readNumber(n, markOf(n))?.value;
      if (fraction === undefined || (units === 0 && doubt.length < 2)) return e;
      const size = fraction.replace(/^[-+]/, "");
      return {
        ...e,
        legs: [{ ...main, amount: main.amount.startsWith("-") ? `-${size}` : size }, ...others],
        flags: [...new Set([...e.flags, "precision-exceeds-currency" as const])].sort(),
      };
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
  const assumed = numbersAssumed(analysis);
  // #2471: in a proven file only the operation's cells whose format is in doubt are asked.
  if (assumed || statement.operationDoubt !== undefined) {
    const zeroTail = zeroTails(rows, analysis, statement, sources, chainRows);
    for (const e of statement.events) {
      if (!assumed) {
        if (e.amountFromOperation && !chainRows.has(e.row))
          for (const cell of amountCells(rows, analysis, e, sources)) {
            const readings = doubtReadings(cell, e.currency, statement.operationDoubt!);
            if (readings) out.push({ kind: "amount", row: e.row, cell: clip(cell), readings });
          }
        continue;
      }
      // #2446: the operation column's own pairs prove its mark.
      if (
        e.amountFromOperation &&
        statement.operationMark !== undefined &&
        statement.operationDoubt === undefined
      )
        continue;
      for (const cell of amountCells(rows, analysis, e, sources)) {
        const n = numberCell(cell);
        if (!n || !isAmbiguousInteger(n)) continue;
        const tailed = zeroTail(n, e.currency, e.amountFromOperation);
        if (chainRows.has(e.row) && tailed === null) continue;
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
