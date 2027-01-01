// The record ledger (ENG-02 FR 4, ENG-07 FR 7, FR 11): every record of the file gets exactly one class with a reason,
// so nothing disappears. A record is what the splitter gave: a quoted field with a line break is one record.
import { Decimal, DomainError } from "@willowsum/domain-kernel";

import type { TableLayout } from "./layout.ts";
import type { RecordMarkOfSplit } from "./table/records.ts";
import {
  findFigures,
  isBalanceWithDate,
  mentionsBalance,
  wordingOf,
  type Wording,
  type Figures,
  type Finding,
  type FigureRecord,
} from "./table/totals.ts";
import { figureLines } from "./status/figures.ts";
import {
  cutColumns,
  extentOf,
  isNoValue,
  looksCutAt,
  looksLikeData,
  looksLikeRow,
  looksUnsplit,
  rowShapeOf,
} from "./table/values.ts";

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
  | "maybe-thousands-comma"
  | "stray-quote"
  | "outside-table"
  | "date-unreadable"
  | "amount-unreadable"
  | "balance-unreadable"
  | "too-few-undated-records"
  | "no-date-above"
  | "no-amount"
  | "balance-word"
  | "balance-two-values"
  | "balance-or-operation"
  | "sum-of-records"
  | "sum-proven-by-balance"
  | "total-does-not-match"
  | "total-or-operation";

export type RecordMark =
  | "date-from-row-above"
  | "pending"
  | "doubtful-quote"
  | "possible-header"
  | "possible-total"
  | "possible-balance";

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
  /** The figures read from the record's cells, whatever its class; null where none was read. */
  readonly amount: Decimal | null;
  readonly balance: Decimal | null;
  /** The printed date and time of the row, where it prints a time of day. Never persisted and never logged. */
  readonly moment?: string;
}

export interface OpenState {
  readonly value: string;
  readonly records: readonly number[];
}

/**
 * A record whose class is the person's choice (ENG-02 FR 6, ENG-08 FR 8). It stays unrecognised until they answer, or
 * an operation marked `possible-balance` where it may be the opening balance printed as an amount.
 */
export interface OpenChoice {
  readonly record: number;
  readonly variants: readonly ["total" | "balance", "operation"] | readonly ["operation", "balance"];
}

export interface PrintedBalance {
  readonly record: number;
  /** Null only for a record the caller named whose figure cannot be read. */
  readonly value: Decimal | null;
}

export interface RecordLedger {
  readonly records: readonly LedgerRecord[];
  readonly counts: Readonly<Record<RecordClass, number>>;
  /** State values whose meaning is not proven (ENG-07 FR 10). */
  readonly openStates: readonly OpenState[];
  readonly openChoices: readonly OpenChoice[];
  /** Totals that do not add up: records that stay unrecognised. */
  readonly failedChecks: readonly number[];
  readonly balances: readonly PrintedBalance[];
  /** Printed balances and surely no operation (ENG-02 FR 10): nothing is left unrecognised. */
  readonly noOperations: boolean;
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

/** What the whole table says about its cells (ENG-02 FR 8). */
interface TableFacts {
  /** The cells up to the last one that is not blank in any record of the table, its header lines included. */
  readonly used: number;
  readonly cut: ReadonlySet<number>;
  /** What most records that do not look cut have, trailing empty cells included. */
  readonly usual: number;
  /** Whether a record outside the table has a date and a figure where its rows have them. */
  readonly isShapedAsRow: (cells: readonly string[]) => boolean;
}

function factsOf(cells: readonly (readonly string[])[], layout: TableLayout): TableFacts {
  const data: (readonly string[])[] = [];
  const lengths = new Map<number, number>();
  let used = 0;
  for (const index of layout.headerRecords) used = Math.max(used, extentOf(cells[index] ?? []));
  for (let index = layout.firstRecord; index <= Math.min(layout.lastRecord, cells.length - 1); index++) {
    const record = cells[index]!;
    if (layout.headerRecords.has(index) || isBlank(record)) continue;
    used = Math.max(used, extentOf(record));
    data.push(record);
    // Cut records have the extra cell themselves: when they are the most, they must not set what is usual.
    if (layout.amountColumns.some((column) => looksCutAt(record, column))) continue;
    lengths.set(record.length, (lengths.get(record.length) ?? 0) + 1);
  }
  let usual = layout.columns;
  for (const [length, count] of lengths) if (count > (lengths.get(usual) ?? 0)) usual = length;
  const looksLikeRows = rowShapeOf(data, Math.min(layout.columns, used));
  const isShapedAsRow = (record: readonly string[]) =>
    looksLikeRows(record) ||
    (layout.readDate(record[layout.dateColumn] ?? "").kind === "value" &&
      layout.amountColumns.some(
        (column) => layout.readFigure(record[column] ?? "", column).kind === "value",
      ));
  return { used, usual, cut: cutColumns(data, layout.amountColumns), isShapedAsRow };
}

/** Whether the table's own readers find a date or an amount in its columns. */
const isReadable = (cells: readonly string[], layout: TableLayout): boolean =>
  layout.readDate(cells[layout.dateColumn] ?? "").kind === "value" ||
  layout.amountColumns.some((column) => layout.readFigure(cells[column] ?? "", column).kind === "value");

const NOTHING = { kind: "empty" } as const;

function readRow(cells: readonly string[], layout: TableLayout, facts: TableFacts): Row {
  const cut = layout.amountColumns.some((column) => facts.cut.has(column) && looksCutAt(cells, column));
  // Trailing cells empty in the whole table are ignored; an extra cell of a record that looks cut is not.
  // So is one more cell than the other records have, whatever stands in the next column (ENG-02 edge case 9).
  const extra =
    cells.length > Math.max(layout.columns, facts.usual) &&
    layout.amountColumns.some((column) => looksCutAt(cells, column));
  const length =
    extra || (cut && cells.length > layout.columns) ? cells.length : Math.min(cells.length, facts.used);
  // With another number of cells the columns are not where they should be: nothing is read from them.
  if (length !== Math.min(layout.columns, facts.used)) return { ...NO_ROW, fault: "cell-count-differs" };
  let fault: RecordReason | null = cut ? "maybe-thousands-comma" : null;
  const dateCell = cells[layout.dateColumn] ?? "";
  const date = isNoValue(dateCell) ? NOTHING : layout.readDate(dateCell);
  if (date.kind === "unreadable") fault ??= "date-unreadable";
  const figure = (column: number) => {
    const cell = cells[column] ?? "";
    return isNoValue(cell) ? NOTHING : layout.readFigure(cell, column);
  };

  let amount: Decimal | null = null;
  for (const column of layout.amountColumns) {
    const reading = figure(column);
    if (reading.kind === "unreadable") fault ??= "amount-unreadable";
    if (reading.kind === "value") amount = (amount ?? new Decimal("0")).plus(reading.value);
  }

  let balance: Decimal | null = null;
  if (layout.balanceColumn !== null) {
    const reading = figure(layout.balanceColumn);
    if (reading.kind === "unreadable") fault ??= "balance-unreadable";
    if (reading.kind === "value") balance = reading.value;
  }

  const printed = [layout.stateColumn ?? []]
    .flat()
    .flatMap((column) => (cells[column] ?? "").trim() || [])
    .join(" | ");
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
  context: {
    undated: number;
    dateAbove: string | null;
    operationAbove: number | null;
    wording: FigureRecord["wording"];
  },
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
  // «Total debits» with no amount is a total that cannot be checked, not a second line of a description.
  const text = hasText && context.wording !== "total";
  if (row.date === null && row.balance === null && text && context.operationAbove !== null) {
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
function misreadHeaders(
  rows: ReadonlyMap<number, Row>,
  layout: TableLayout,
  isTotalLine: (index: number) => boolean,
): ReadonlySet<number> {
  const misread = new Set<number>();
  const pass = (indexes: Iterable<number>): void => {
    let neighbour: Row | null = null;
    for (const index of indexes) {
      const row = rows.get(index);
      if (row === undefined) continue;
      if (layout.headerRecords.has(index)) {
        const chained =
          neighbour !== null && (continuesChain(neighbour, row) || continuesChain(row, neighbour));
        const pending = row.pending && row.amount !== null;
        if (!chained && !pending && row.date === null) continue;
        misread.add(index);
      }
      // No line of text alone, total or pending record without a balance parts a row from the balance next to it.
      if (layout.totalRecords.has(index) || isTotalLine(index) || (row.pending && row.balance === null))
        continue;
      if (row.date !== null || row.amount !== null || row.balance !== null) neighbour = row;
    }
  };
  pass(rows.keys());
  pass([...rows.keys()].reverse());
  return misread;
}

export class TableOrderError extends DomainError {
  constructor() {
    super("TABLES_OVERLAP", "Tables of one file follow one another");
  }
}

interface Account {
  readonly records: LedgerRecord[];
  readonly openStates: Map<string, number[]>;
  readonly openChoices: OpenChoice[];
  readonly failedChecks: number[];
  readonly balances: PrintedBalance[];
}

const FOUND: Readonly<Record<Finding, readonly [RecordClass, RecordReason]>> = {
  balance: ["balance", "balance-word"],
  "balance-two-values": ["unrecognised", "balance-two-values"],
  "balance-or-operation": ["unrecognised", "balance-or-operation"],
  total: ["total", "sum-of-records"],
  "total-by-balance": ["total", "sum-proven-by-balance"],
  "total-does-not-match": ["unrecognised", "total-does-not-match"],
  "total-or-operation": ["unrecognised", "total-or-operation"],
};

const BALANCE_LINES: ReadonlySet<string> = new Set(["opening", "closing"]);
const BALANCE_CELLS_MAX = 16;
const DATE_SHAPE = /\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/;
const NO_FIGURES: Figures = { findings: new Map(), sumLike: new Set(), carryLike: new Set() };

/** ENG-02 FR 6, FR 11 over the data records of one table. */
function figuresOf(
  rows: ReadonlyMap<number, Row>,
  layout: TableLayout,
  wordings: ReadonlyMap<number, FigureRecord["wording"]>,
  isData: (index: number) => boolean,
): Figures {
  const records: FigureRecord[] = [];
  for (const [index, row] of rows) {
    const known = layout.balanceRecords.has(index)
      ? "balance"
      : layout.totalRecords.has(index)
        ? "total"
        : layout.operationRecords?.has(index)
          ? "operation"
          : null;
    const inRange = index >= layout.firstRecord && index <= layout.lastRecord;
    if (!isData(index) && !((known === "balance" || known === "total") && inRange)) continue;
    records.push({
      index,
      // Named an operation: its words no longer make it anything else.
      wording: known === "operation" ? "other" : wordings.get(index)!,
      known,
      sound: row.fault === null,
      amount: row.amount,
      balance: row.balance,
      dated: row.date !== null,
      pending: row.pending,
      moment: layout.moments?.get(index),
    });
  }
  return findFigures(records, layout.balanceColumn !== null);
}

/** The ends of a table's operations that may be the first in time: one where the dates tell the order. */
function oldestEnds(
  operations: readonly LedgerRecord[],
  orderUnknown: boolean,
): readonly ("first" | "last")[] {
  const dates = operations.flatMap((record) => record.date ?? []);
  const [first, last] = [dates[0], dates.at(-1)];
  if (!orderUnknown && first !== undefined && first !== last) {
    const runs = (up: boolean) =>
      dates.every((date, i) => i === 0 || date === dates[i - 1] || date > dates[i - 1]! === up);
    if (runs(true)) return ["first"];
    if (runs(false)) return ["last"];
  }
  return ["first", "last"];
}

/**
 * ENG-02 FR 6, ENG-08 FR 8: the first operation in time whose amount is its own printed balance looks the same as the
 * opening balance of the file, and so does, without a balance, a record of a balance word and a date. Such a record stays
 * an operation and the person is asked. Records of one table, from `from` in the account.
 */
function askOpenings(
  cells: readonly (readonly string[])[],
  layout: TableLayout,
  account: Account,
  from: number,
): void {
  const records = account.records.slice(from);
  // A pending operation is among the newest.
  const operations = records.filter(
    ({ class: kind, marks }) => kind === "operation" && !marks.includes("pending"),
  );
  if (operations.length === 0) return;
  const ends = oldestEnds(operations, layout.orderUnknown ?? false);
  const asked = new Set<number>();
  for (const end of ends) {
    const record = end === "first" ? operations[0]! : operations.at(-1)!;
    const { index, amount, balance } = record;
    if (asked.has(index) || layout.operationRecords?.has(index) || amount!.isZero()) continue;
    const text = layout.descriptionColumns.map((column) => cells[index]![column] ?? "").join(" ");
    if (balance === null ? !isBalanceWithDate(text) : !amount!.abs().equals(balance.abs())) continue;
    // Where the order is known, a balance printed before it that the amount moves proves an operation.
    if (balance !== null && ends.length === 1) {
      const older = records.filter(
        (other) => other.class === "balance" && (end === "first" ? other.index < index : other.index > index),
      );
      const before = end === "first" ? older.at(-1) : older[0];
      const value = before?.balance ?? before?.amount;
      if (value && value.plus(amount!).equals(balance)) continue;
    }
    asked.add(index);
    const marks: RecordMark[] = record.marks.includes("possible-balance")
      ? [...record.marks]
      : [...record.marks, "possible-balance"];
    account.records[account.records.indexOf(record, from)] = { ...record, marks };
    account.openChoices.push({
      record: index,
      variants: mentionsBalance(text) ? ["balance", "operation"] : ["operation", "balance"],
    });
  }
}

/** Whether the cell is a formula without a stored value (ENG-13 FR 6); only a reader of books knows it. */
export type UnvaluedCell = (record: number, column: number) => boolean;

/**
 * Whether a line about to be set aside may be an operation whose values were never stored: its date and amount are such
 * formulas, or every filled cell is one and the line stands right under a table or between a header and the first row. A
 * total after a blank line has no date and is not under the table: it stays what it was.
 */
function hidesOperation(
  record: readonly string[],
  index: number,
  layout: TableLayout,
  unvalued: UnvaluedCell,
  under: boolean,
  /** The first header line of the table; found once, not for every line. */
  firstHeader: number,
): boolean {
  if (unvalued(index, layout.dateColumn) && layout.amountColumns.some((column) => unvalued(index, column))) {
    return true;
  }
  const belowHeader = index <= layout.lastRecord && firstHeader < index;
  return (under || belowHeader) && record.every((cell, column) => cell === "" || unvalued(index, column));
}

/**
 * One file is read through many ledgers, and the words of a long text cost its length each time. Kept by the row itself:
 * one entry a row at most, gone with the file, and no text is held twice.
 */
const keptWordings = new WeakMap<
  readonly string[],
  { readonly columns: string; readonly wording: Wording }
>();

function wordingOfRow(record: readonly string[], columns: readonly number[]): Wording {
  const key = columns.join();
  const known = keptWordings.get(record);
  if (known?.columns === key) return known.wording;
  const wording = wordingOf(columns.map((column) => record[column] ?? "").join(" "));
  keptWordings.set(record, { columns: key, wording });
  return wording;
}

/**
 * The records from `from` up to `to`: one table with what stands before it and, for the last, after it. Without a layout
 * the file has no table at all.
 */
function accountFor(
  cells: readonly (readonly string[])[],
  layout: TableLayout | null,
  marks: readonly (readonly RecordMarkOfSplit[])[],
  span: { readonly from: number; readonly to: number; readonly previous: TableLayout | null },
  account: Account,
  unvalued: UnvaluedCell | null,
): void {
  const facts = layout ? factsOf(cells, layout) : null;
  const rows = new Map<number, Row>();
  for (let index = span.from; layout && facts && index < span.to; index++) {
    const record = cells[index]!;
    if (isBlank(record)) continue;
    const row = readRow(record, layout, facts);
    rows.set(index, marks[index]?.includes("stray-quote") ? { ...row, fault: "stray-quote" } : row);
  }
  const wordings = new Map<number, Wording>();
  for (const index of layout ? rows.keys() : []) {
    wordings.set(index, wordingOfRow(cells[index]!, layout!.descriptionColumns));
  }
  const misread = layout
    ? misreadHeaders(rows, layout, (index) => wordings.get(index) === "total")
    : new Set<number>();
  const isData = (index: number) => misread.has(index) || isDataRecord(index, layout!);
  const figures = layout ? figuresOf(rows, layout, wordings, isData) : NO_FIGURES;
  let undated = 0;
  for (const [index, row] of rows) {
    // What is found to be a balance or a total is not an undated operation.
    if (layout && isUndatedCandidate(row) && !figures.findings.has(index) && isData(index)) undated++;
  }
  let dateAbove: string | null = null;
  let operationAbove: number | null = null;
  /** The last line found to stand right under a table. */
  let lastUnder = -2;
  let firstHeader = Infinity;
  for (const header of layout?.headerRecords ?? []) firstHeader = Math.min(firstHeader, header);
  const added = account.records.length;

  for (let index = span.from; index < span.to; index++) {
    const record = cells[index]!;
    const row = rows.get(index) ?? null;
    const before = !layout || index < layout.firstRecord;
    const outside = !layout || (!misread.has(index) && (before || index > layout.lastRecord));
    // Outside a table only the intro of the first one may hold figures; elsewhere they may be a lost row, also when only
    // the readers of a table next to it know the date or the amount («120,50 грн» has no shape of a figure).
    const lost = () =>
      looksUnsplit(record) ||
      (layout && before && !span.previous
        ? facts!.isShapedAsRow(record) || looksLikeRow(record)
        : looksLikeData(record) ||
          [span.previous, layout].some((table) => table !== null && isReadable(record, table)) ||
          ((marks[index]?.length ?? 0) > 0 && record.some((cell) => /\d/.test(cell))));

    const finding = figures.findings.get(index);
    let verdict: Verdict;
    if (isBlank(record)) verdict = plain("empty", "blank");
    else if (layout?.headerRecords.has(index) && !misread.has(index))
      verdict = plain("header", "header-line");
    else if (row?.fault === "stray-quote" && (!outside || lost()))
      verdict = plain("unrecognised", "stray-quote");
    else if (layout?.balanceRecords.has(index)) verdict = plain("balance", "known-balance");
    else if (layout?.totalRecords.has(index)) verdict = plain("total", "known-total");
    else if (finding !== undefined) verdict = plain(...FOUND[finding]);
    // ENG-02@engine FR 6: an undated line under the operations that names a balance of the statement is that balance.
    else if (
      !before &&
      (outside || row!.date === null) &&
      // A dated line is for the status to explain (ENG-07@engine FR 2).
      !record.some((cell) => DATE_SHAPE.test(cell)) &&
      // A balance line has a few cells; reading every wide line of a long run is slow (FR 7).
      record.filter((cell) => cell !== "").length <= BALANCE_CELLS_MAX &&
      figureLines(cells, [index]).some(({ kind }) => BALANCE_LINES.has(kind))
    )
      verdict = plain("balance", "balance-word");
    else if (outside && (lost() || (marks[index]?.includes("off-grid") && looksLikeData(record))))
      verdict = plain("unrecognised", "outside-table");
    else if (outside && before) verdict = plain("intro", "before-table");
    else if (outside) verdict = plain("footer", "after-table");
    else {
      const wording = wordings.get(index)!;
      verdict = classifyRow(record, row!, layout!, { undated, dateAbove, operationAbove, wording });
    }
    if (unvalued && layout && ["intro", "header", "footer"].includes(verdict.class)) {
      const under = [layout.lastRecord, span.previous?.lastRecord, lastUnder].includes(index - 1);
      // A line between two tables may be a lost row of the one above, whose columns differ.
      const above = span.previous;
      if (
        hidesOperation(record, index, layout, unvalued, under, firstHeader) ||
        // Every line here is after that table: its header lines do not count.
        (above !== null && hidesOperation(record, index, above, unvalued, under, Infinity))
      ) {
        verdict = plain("unrecognised", "outside-table");
        if (under) lastUnder = index;
      }
    }
    const possible: RecordMark[] = figures.sumLike.has(index) ? ["possible-total"] : [];
    if (figures.carryLike.has(index)) possible.push("possible-balance");
    verdict = { ...verdict, marks: [...verdict.marks, ...possible] };
    if (marks[index]?.includes("doubtful-quote")) {
      verdict = { ...verdict, marks: [...verdict.marks, "doubtful-quote"] };
    }
    if (layout?.doubtfulHeaders?.has(index)) {
      verdict = { ...verdict, marks: [...verdict.marks, "possible-header"] };
    }

    // Empty and header lines (a page break) do not part an operation from its text.
    if (verdict.class === "operation") operationAbove = index;
    else if (!["continuation", "empty", "header"].includes(verdict.class)) operationAbove = null;

    // A found balance or total is the nearest dated record too; one left unrecognised hides which date is the nearest.
    if (finding !== undefined && row!.date !== null && row!.date !== dateAbove) {
      dateAbove = verdict.class === "unrecognised" ? null : row!.date;
    }
    if (row !== null && !outside && !finding && !["header", "continuation"].includes(verdict.class)) {
      // A data record whose date cannot be told hides which date is the nearest one: none is passed down.
      const unknown = ["date-unreadable", "cell-count-differs", "stray-quote"].includes(row.fault ?? "");
      if (row.date !== null) dateAbove = row.date;
      else if (unknown && verdict.class === "unrecognised") dateAbove = null;
    }
    if ((verdict.class === "operation" || verdict.class === "unrecognised") && row?.openState != null) {
      const seen = account.openStates.get(row.openState);
      if (seen === undefined) account.openStates.set(row.openState, [index]);
      else seen.push(index);
    }
    if (verdict.class === "balance") {
      account.balances.push({ record: index, value: row?.balance ?? row?.amount ?? null });
    }
    if (finding === "total-or-operation" || finding === "balance-or-operation") {
      const figure = finding === "total-or-operation" ? "total" : "balance";
      account.openChoices.push({ record: index, variants: [figure, "operation"] });
    }
    if (verdict.reason === "total-does-not-match") account.failedChecks.push(index);
    account.records.push({ index, ...verdict, amount: row?.amount ?? null, balance: row?.balance ?? null });
  }
  if (layout) askOpenings(cells, layout, account, added);
}

/**
 * Gives every record one class. Several tables of one file (ENG-02 FR 7) are each read by their own layout, in file
 * order, into one account; the lines between two belong to the one that follows. `marks` are the splitter's, by record.
 * Throws `NothingToImportError` for a non-empty file without any operation and balance.
 */
export function buildLedger(
  cells: readonly (readonly string[])[],
  layout: TableLayout | readonly TableLayout[],
  marks: readonly (readonly RecordMarkOfSplit[])[] = [],
  /** For a book: without it no cell is taken for a formula, so a text that only starts with «=» changes nothing. */
  unvalued: UnvaluedCell | null = null,
): RecordLedger {
  const layouts: readonly TableLayout[] = [layout].flat();
  const account: Account = {
    records: [],
    openStates: new Map(),
    openChoices: [],
    failedChecks: [],
    balances: [],
  };
  let from = 0;
  layouts.forEach((table, k) => {
    if (k > 0 && table.firstRecord < from) throw new TableOrderError();
    const to = k === layouts.length - 1 ? cells.length : Math.min(cells.length, table.lastRecord + 1);
    accountFor(cells, table, marks, { from, to, previous: layouts[k - 1] ?? null }, account, unvalued);
    from = to;
  });
  if (layouts.length === 0)
    accountFor(cells, null, marks, { from: 0, to: cells.length, previous: null }, account, unvalued);

  const { records, openStates, openChoices, failedChecks, balances } = account;
  const counts = Object.fromEntries(RECORD_CLASSES.map((name) => [name, 0])) as Record<RecordClass, number>;
  for (const record of records) counts[record.class] += 1;
  const ledger: RecordLedger = {
    records,
    counts,
    openStates: [...openStates].map(([value, indexes]) => ({ value, records: indexes })),
    openChoices,
    failedChecks,
    balances,
    noOperations: balances.length > 0 && counts.operation === 0 && counts.unrecognised === 0,
  };
  openChoices.sort((a, b) => a.record - b.record);
  const nonEmpty = counts.empty < records.length && openChoices.length === 0;
  if (nonEmpty && counts.operation === 0 && counts.balance === 0) throw new NothingToImportError(ledger);
  return ledger;
}
