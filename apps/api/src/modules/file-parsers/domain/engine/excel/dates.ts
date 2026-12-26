// Whether the typed cells of a date column prove the order of day and month (ENG-13 FR 2). A program that opened a CSV
// with other settings stores 3 April as 4 March without a trace, so a typed date proves nothing by itself.
import { isNoValue } from "../table/values.ts";
import { CELL_KINDS, isDay, type CellKind } from "./values.ts";

export interface SheetCell {
  readonly text: string;
  readonly kind: CellKind;
}

export interface DateEvidence {
  /** The statement's period, ISO dates. */
  readonly period?: { readonly from: string; readonly to: string } | undefined;
  /** The other date columns of the same table, on the same rows. */
  readonly otherColumns?: readonly (readonly SheetCell[])[] | undefined;
}

/** One cell of an open column: never a bare ISO text, which the reader of text dates takes as proven. */
export type DateCell =
  | { readonly kind: "typed"; readonly iso: string }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "empty" };

export interface DateOption {
  readonly order: "stored" | "swapped";
  readonly cells: readonly DateCell[];
}

/** A cell that reads as two different days: the example of the question. */
export interface TwoReadings {
  readonly row: number;
  readonly stored: string;
  readonly swapped: string;
}

export type TypedDates =
  /** No typed cell: the reader of text dates decides. */
  | { readonly state: "text" }
  /** ISO dates, with the time where a cell has one; empty cells stay empty. */
  | { readonly state: "proven"; readonly cells: readonly string[] }
  | {
      readonly state: "open";
      readonly options: readonly [DateOption, DateOption];
      /** At most two, of different dates. */
      readonly examples: readonly TwoReadings[];
    };

const ISO = /^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/;

const typedOf = ({ text, kind }: SheetCell): string | null =>
  kind === CELL_KINDS.date && ISO.test(text) && isDay(text.slice(0, 10)) ? text : null;

/** Day and month changed over; null where the day is above 12, so no program could have mistaken it. */
function swappedOf(iso: string): string | null {
  const day = iso.slice(8, 10);
  return Number(day) > 12 ? null : `${iso.slice(0, 5)}${day}-${iso.slice(5, 7)}${iso.slice(10)}`;
}

const isEmpty = (cell: SheetCell): boolean => cell.kind !== CELL_KINDS.formula && isNoValue(cell.text);

/** The typed dates of a column whose filled cells are all typed; null when some are not. */
function allTyped(cells: readonly SheetCell[]): string[] | null {
  const dates: string[] = [];
  for (const cell of cells) {
    if (isEmpty(cell)) continue;
    const date = typedOf(cell);
    if (date === null) return null;
    dates.push(date);
  }
  return dates;
}

const provenByDay = (dates: readonly string[] | null): boolean =>
  dates !== null && dates.some((date) => swappedOf(date) === null);

function provenByPeriod(dates: readonly string[], period: DateEvidence["period"]): boolean {
  if (!period) return false;
  const inside = (date: string) => date.slice(0, 10) >= period.from && date.slice(0, 10) <= period.to;
  // Every swapped day exists here: a day above 12 is proof by itself.
  return dates.every(inside) && dates.some((date) => !inside(swappedOf(date) ?? date));
}

/** `cells`: the date column on the rows that count. */
export function typedDates(cells: readonly SheetCell[], evidence: DateEvidence = {}): TypedDates {
  if (!cells.some((cell) => typedOf(cell) !== null)) return { state: "text" };
  const dates = allTyped(cells);
  if (
    dates !== null &&
    (provenByDay(dates) ||
      provenByPeriod(dates, evidence.period) ||
      (evidence.otherColumns ?? []).some((other) => provenByDay(allTyped(other))))
  ) {
    return { state: "proven", cells: cells.map((cell) => typedOf(cell) ?? "") };
  }
  const examples: TwoReadings[] = [];
  const option = (order: DateOption["order"]): DateOption => ({
    order,
    cells: cells.map((cell): DateCell => {
      const date = typedOf(cell);
      if (date !== null) return { kind: "typed", iso: order === "stored" ? date : (swappedOf(date) ?? date) };
      return isEmpty(cell) ? { kind: "empty" } : { kind: "text", text: cell.text };
    }),
  });
  cells.forEach((cell, row) => {
    const stored = typedOf(cell);
    const swapped = stored === null ? null : swappedOf(stored);
    if (stored === null || swapped === null || swapped === stored || examples.length === 2) return;
    if (!examples.some((other) => other.stored === stored)) examples.push({ row, stored, swapped });
  });
  return { state: "open", options: [option("stored"), option("swapped")], examples };
}
