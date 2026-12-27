// Every record of a table that is no operation of the reading, with its reason (ENG-06 FR 10, edge case 8): nothing
// vanishes. Reasons are codes; no cell text is carried.
import type { LedgerRecord, RecordClass, RecordMark, RecordReason } from "../ledger.ts";
import type { FoundTable } from "../table/find.ts";
import { isNoValue } from "../table/values.ts";
import { feeCell, looseFee } from "./fee.ts";
import { HEADER_WORDS, named, type Table } from "./roles.ts";

/**
 * `securities-quantity`: a count of papers and no money. `securities-fee`: a count of papers, no amount and a fee.
 * `not-read`: no columns are chosen, so the row is unread.
 * `no-account-amount`: the row prints no amount in the currency of the account.
 */
export type ReportReason =
  | RecordReason
  | "securities-quantity"
  | "securities-fee"
  | "not-read"
  | "no-account-amount"
  | "state-not-passing";

export interface ReportRow {
  readonly record: number;
  readonly class: RecordClass;
  readonly reason: ReportReason;
  /**
   * `fee-unchecked`: the row has a fee and no amount, so its money is in no operation. `state-unplaced`: a state printed
   * beside may be of this row.
   */
  readonly marks: readonly (RecordMark | "fee-unchecked" | "state-unplaced")[];
}

interface ReportInput {
  readonly cells: readonly (readonly string[])[];
  readonly found: FoundTable;
  readonly table: Table;
  readonly ledger: { readonly records: readonly LedgerRecord[] } | null;
  /** The amount columns of the ledger. */
  readonly amountColumns: readonly number[];
  readonly operations: ReadonlySet<number>;
  readonly setAside: ReadonlySet<number>;
  /** Rows whose state the person says the money will not pass under. */
  readonly voided: ReadonlySet<number>;
  /** Rows a state printed beside them may be of. */
  readonly unplaced: ReadonlySet<number>;
}

const hasFeeMoney = (table: Table, taken: readonly number[], row: number): boolean => {
  const cell = feeCell(table, row);
  return !!cell?.fee || !!cell?.unread || looseFee(table, taken, row);
};

export function reportOf(input: ReportInput): ReportRow[] {
  const { cells, found, table, ledger, amountColumns, operations } = input;
  const headers = new Set(found.headerRecords);
  let from = found.firstRecord;
  for (const header of headers) from = Math.min(from, header);
  const byRecord = new Map(ledger?.records.map((record) => [record.index, record]));
  const holdings = [...table.figures.keys()].filter(
    (column) => !amountColumns.includes(column) && named(table.headers[column]!, HEADER_WORDS.holding),
  );
  const unread = (record: number): ReportRow => {
    const blank = cells[record]!.every((cell) => cell.trim() === "");
    if (headers.has(record)) return { record, class: "header", reason: "header-line", marks: [] };
    if (blank) return { record, class: "empty", reason: "blank", marks: [] };
    return { record, class: "unrecognised", reason: "not-read", marks: [] };
  };
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const rows: ReportRow[] = [];
  for (let record = from; record <= found.lastRecord; record++) {
    if (operations.has(record)) continue;
    const own = byRecord.get(record);
    if (input.voided.has(record)) {
      rows.push({ record, class: "unrecognised", reason: "state-not-passing", marks: own?.marks ?? [] });
      continue;
    }
    if (input.setAside.has(record)) {
      const marks = own?.marks ?? [];
      rows.push({ record, class: "unrecognised", reason: "no-account-amount", marks });
      continue;
    }
    if (!own) {
      rows.push(unread(record));
      continue;
    }
    const filled = (column: number) => !isNoValue(cells[record]![column] ?? "");
    const moneyless =
      (own.class === "unrecognised" || own.class === "continuation") &&
      amountColumns.length > 0 &&
      !amountColumns.some(filled);
    const papers = moneyless && holdings.some(filled);
    const row = rowOf.get(record);
    const fee = moneyless && row !== undefined && hasFeeMoney(table, amountColumns, row);
    rows.push({
      record,
      class: papers ? "unrecognised" : own.class,
      reason: papers ? (fee ? "securities-fee" : "securities-quantity") : own.reason,
      marks: fee ? [...own.marks, "fee-unchecked"] : own.marks,
    });
  }
  return rows.map((row) =>
    input.unplaced.has(row.record) ? { ...row, marks: [...row.marks, "state-unplaced" as const] } : row,
  );
}
