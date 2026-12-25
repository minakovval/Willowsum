// The record ledger (ENG-02 FR 4, ENG-07 FR 7, FR 11): every record of the file gets exactly one class with a reason,
// so nothing disappears. A record is what the splitter gave: a quoted field with a line break is one record.
import { Decimal, DomainError } from "@willowsum/domain-kernel";

import type { TableLayout } from "./layout.ts";

export const RECORD_CLASSES = [
  "intro",
  "header",
  "operation",
  "continuation",
  "balance",
  "total",
  "footer",
  "empty",
  "unrecognised",
] as const;
export type RecordClass = (typeof RECORD_CLASSES)[number];

export type RecordReason =
  | "before-table"
  | "header-line"
  | "after-table"
  | "blank"
  | "known-balance"
  | "known-total"
  | "date-and-amount"
  | "pending-without-date"
  | "date-of-row-above"
  | "text-of-operation-above"
  | "cell-count-differs"
  | "date-unreadable"
  | "amount-unreadable"
  | "balance-unreadable"
  | "too-few-undated-records"
  | "no-date-above"
  | "no-amount";

export type RecordMark = "date-from-row-above" | "pending";

export interface LedgerRecord {
  /** Index of the record in the file, from 0. */
  readonly index: number;
  readonly class: RecordClass;
  readonly reason: RecordReason;
  readonly marks: readonly RecordMark[];
  /** The operation's date; null for a pending operation without a posting date and for every other class. */
  readonly date: string | null;
  /** For a continuation, the index of its operation. */
  readonly continuationOf: number | null;
}

export interface OpenState {
  readonly value: string;
  readonly records: readonly number[];
}

export interface RecordLedger {
  readonly records: readonly LedgerRecord[];
  readonly counts: Readonly<Record<RecordClass, number>>;
  /** State values whose meaning is not proven (ENG-07 FR 10). */
  readonly openStates: readonly OpenState[];
}

/** ENG-02 FR 4: fewer undated records with an amount than this in a table are not given the date above. */
export const MIN_UNDATED_RECORDS_FOR_DATE_ABOVE = 2;

/** ENG-07 FR 11: a non-empty file with neither an operation nor a balance is not a successful import. */
export class NothingToImportError extends DomainError {
  readonly reason: "table-records-unrecognised" | "no-operation-records";
  /** Private: it holds cell texts, which a logged or serialised error must not print. */
  readonly #ledger: RecordLedger;

  constructor(ledger: RecordLedger) {
    super("NOTHING_TO_IMPORT", "The file has no operation and no balance");
    this.#ledger = ledger;
    this.reason = ledger.counts.unrecognised > 0 ? "table-records-unrecognised" : "no-operation-records";
  }

  /** The full account of the file, for the report. */
  get ledger(): RecordLedger {
    return this.#ledger;
  }
}

/** A table record read cell by cell; `fault` says why it cannot be an operation. */
interface Row {
  readonly fault: RecordReason | null;
  readonly date: string | null;
  readonly amount: Decimal | null;
  readonly balance: Decimal | null;
  readonly pending: boolean;
  /** The printed state, when its meaning is not proven. */
  readonly openState: string | null;
}

const NO_ROW = { date: null, amount: null, balance: null, pending: false, openState: null } as const;

function readRow(cells: readonly string[], layout: TableLayout): Row {
  // With another number of cells the columns are not where they should be: nothing is read from them.
  if (cells.length !== layout.columns) return { ...NO_ROW, fault: "cell-count-differs" };
  let fault: RecordReason | null = null;
  const date = layout.readDate(cells[layout.dateColumn] ?? "");
  if (date.kind === "unreadable") fault = "date-unreadable";

  let amount: Decimal | null = null;
  for (const column of layout.amountColumns) {
    const reading = layout.readFigure(cells[column] ?? "", column);
    if (reading.kind === "unreadable") fault ??= "amount-unreadable";
    if (reading.kind === "value") amount = (amount ?? new Decimal("0")).plus(reading.value);
  }

  let balance: Decimal | null = null;
  if (layout.balanceColumn !== null) {
    const reading = layout.readFigure(cells[layout.balanceColumn] ?? "", layout.balanceColumn);
    if (reading.kind === "unreadable") fault ??= "balance-unreadable";
    if (reading.kind === "value") balance = reading.value;
  }

  const printed = layout.stateColumn === null ? "" : (cells[layout.stateColumn] ?? "").trim();
  const state = printed === "" ? null : layout.readState(printed);
  return {
    fault,
    date: date.kind === "value" ? date.value : null,
    amount,
    balance,
    pending: state?.pending ?? false,
    openState: state?.open ? printed : null,
  };
}

const isBlank = (cells: readonly string[]): boolean => cells.every((cell) => cell.trim() === "");

/** A record the layout places among the data: not a header, balance or total. */
function isDataRecord(index: number, layout: TableLayout): boolean {
  return (
    index >= layout.firstRecord &&
    index <= layout.lastRecord &&
    !layout.headerRecords.has(index) &&
    !layout.balanceRecords.has(index) &&
    !layout.totalRecords.has(index)
  );
}

const isUndatedCandidate = (row: Row): boolean =>
  row.fault === null && row.date === null && row.amount !== null && !row.pending;

type Verdict = Pick<LedgerRecord, "class" | "reason" | "marks" | "date" | "continuationOf">;

const plain = (cls: RecordClass, reason: RecordReason): Verdict => ({
  class: cls,
  reason,
  marks: [],
  date: null,
  continuationOf: null,
});

function classifyRow(
  cells: readonly string[],
  row: Row,
  layout: TableLayout,
  context: { undated: number; dateAbove: string | null; operationAbove: number | null },
): Verdict {
  if (row.fault !== null) return plain("unrecognised", row.fault);
  const operation = (reason: RecordReason, date: string | null, marks: RecordMark[]): Verdict => ({
    class: "operation",
    reason,
    marks: row.pending ? [...marks, "pending"] : marks,
    date,
    continuationOf: null,
  });
  if (row.amount !== null) {
    if (row.date !== null) return operation("date-and-amount", row.date, []);
    // A pending record never takes the date above (ENG-02 FR 4).
    if (row.pending) return operation("pending-without-date", null, []);
    if (context.undated < MIN_UNDATED_RECORDS_FOR_DATE_ABOVE) {
      return plain("unrecognised", "too-few-undated-records");
    }
    if (context.dateAbove === null) return plain("unrecognised", "no-date-above");
    return operation("date-of-row-above", context.dateAbove, ["date-from-row-above"]);
  }
  const hasText = layout.descriptionColumns.some((column) => (cells[column] ?? "").trim() !== "");
  if (row.date === null && row.balance === null && hasText && context.operationAbove !== null) {
    return { ...plain("continuation", "text-of-operation-above"), continuationOf: context.operationAbove };
  }
  return plain("unrecognised", "no-amount");
}

/** The newer row carries the balance chain on from the older one: previous balance + amount = balance, exactly. */
const continuesChain = (older: Row, newer: Row): boolean =>
  older.balance !== null &&
  newer.amount !== null &&
  newer.balance !== null &&
  older.balance.plus(newer.amount).equals(newer.balance);

/**
 * The header lines that are table records after all (ENG-07 FR 7): they have a readable date, are pending with an
 * amount, or stand in the balance chain with the nearest row above or below. The file may run oldest or newest first, so
 * both ways count. What cannot be read in such a line does not keep it a header: `classifyRow` makes it unrecognised,
 * which a person sees.
 */
function misreadHeaders(rows: readonly (Row | null)[], layout: TableLayout): ReadonlySet<number> {
  const misread = new Set<number>();
  const pass = (indexes: Iterable<number>): void => {
    let neighbour: Row | null = null;
    for (const index of indexes) {
      const row = rows[index] ?? null;
      if (row === null) continue;
      if (layout.headerRecords.has(index)) {
        const chained =
          neighbour !== null && (continuesChain(neighbour, row) || continuesChain(row, neighbour));
        const pending = row.pending && row.amount !== null;
        if (!chained && !pending && row.date === null) continue;
        misread.add(index);
      }
      // No line of text alone, total or pending record without a balance parts a row from the balance next to it.
      if (layout.totalRecords.has(index) || (row.pending && row.balance === null)) continue;
      if (row.date !== null || row.amount !== null || row.balance !== null) neighbour = row;
    }
  };
  pass(rows.keys());
  pass([...rows.keys()].reverse());
  return misread;
}

/**
 * Gives every record one class. Throws `NothingToImportError` for a non-empty file without any operation and balance.
 */
export function buildLedger(cells: readonly (readonly string[])[], layout: TableLayout): RecordLedger {
  const rows = cells.map((record) => (isBlank(record) ? null : readRow(record, layout)));
  const misread = misreadHeaders(rows, layout);
  const isHeader = (index: number) => layout.headerRecords.has(index) && !misread.has(index);
  const undated = rows.filter(
    (row, index) =>
      row !== null && isUndatedCandidate(row) && (misread.has(index) || isDataRecord(index, layout)),
  ).length;

  const counts = Object.fromEntries(RECORD_CLASSES.map((name) => [name, 0])) as Record<RecordClass, number>;
  const openStates = new Map<string, number[]>();
  let dateAbove: string | null = null;
  let operationAbove: number | null = null;

  const records = cells.map((record, index): LedgerRecord => {
    const row = rows[index] ?? null;
    const outside = !misread.has(index) && (index < layout.firstRecord || index > layout.lastRecord);

    let verdict: Verdict;
    if (row === null) verdict = plain("empty", "blank");
    else if (isHeader(index)) verdict = plain("header", "header-line");
    else if (layout.balanceRecords.has(index)) verdict = plain("balance", "known-balance");
    else if (layout.totalRecords.has(index)) verdict = plain("total", "known-total");
    else if (outside && index < layout.firstRecord) verdict = plain("intro", "before-table");
    else if (outside) verdict = plain("footer", "after-table");
    else verdict = classifyRow(record, row, layout, { undated, dateAbove, operationAbove });

    counts[verdict.class] += 1;
    // Empty and header lines (a page break) do not part an operation from its text.
    if (verdict.class === "operation") operationAbove = index;
    else if (!["continuation", "empty", "header"].includes(verdict.class)) operationAbove = null;

    if (row !== null && !outside && !["header", "continuation"].includes(verdict.class)) {
      // A data record whose date cannot be told hides which date is the nearest one: none is passed down.
      const unknown = row.fault === "date-unreadable" || row.fault === "cell-count-differs";
      if (row.date !== null) dateAbove = row.date;
      else if (unknown && verdict.class === "unrecognised") dateAbove = null;
    }
    if ((verdict.class === "operation" || verdict.class === "unrecognised") && row?.openState != null) {
      const seen = openStates.get(row.openState);
      if (seen === undefined) openStates.set(row.openState, [index]);
      else seen.push(index);
    }
    return { index, ...verdict };
  });

  const ledger: RecordLedger = {
    records,
    counts,
    openStates: [...openStates].map(([value, indexes]) => ({ value, records: indexes })),
  };
  const nonEmpty = counts.empty < records.length;
  if (nonEmpty && counts.operation === 0 && counts.balance === 0) throw new NothingToImportError(ledger);
  return ledger;
}
