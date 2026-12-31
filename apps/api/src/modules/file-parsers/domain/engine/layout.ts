// What the ledger is given (ENG-02 FR 4). A later part finds the layout; this part only applies it. No language word,
// bank name or date format lives here: everything a region decides comes in as data or as an injected reader.
import type { Decimal } from "@willowsum/domain-kernel";

/** The answer of an injected reader: a value, no value, or text it cannot read. */
export type CellReading<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "empty" }
  | { readonly kind: "unreadable" };

/** What is known about a printed state value (ENG-07 FR 10). The meaning is never guessed here. */
export interface StateFact {
  /** The value means the money has not moved yet: the first reading of the record is «pending». */
  readonly pending: boolean;
  /** The meaning is not proven, so the value stays an open field of the result. */
  readonly open: boolean;
}

export interface TableLayout {
  /**
   * Records that are header lines, repeated ones included. A record with another number of cells than the table does not
   * belong here unless it is surely a title: nothing is read from it, so the ledger cannot tell it from a lost row.
   */
  readonly headerRecords: ReadonlySet<number>;
  /** Lines of words that may or may not be a header: whatever class they get, the record carries the doubt. */
  readonly doubtfulHeaders?: ReadonlySet<number>;
  /** First and last record of the table's data; what is before is intro, what is after is footer. */
  readonly firstRecord: number;
  readonly lastRecord: number;
  readonly columns: number;
  readonly dateColumn: number;
  readonly amountColumns: readonly number[];
  readonly balanceColumn: number | null;
  /** Several state columns are read as one value. */
  readonly stateColumn: number | readonly number[] | null;
  readonly descriptionColumns: readonly number[];
  /** Records the caller knows to print a balance or a total; the ledger finds the rest itself and these win. */
  readonly balanceRecords: ReadonlySet<number>;
  readonly totalRecords: ReadonlySet<number>;
  /** Records a person named operations: nothing is asked about them. */
  readonly operationRecords?: ReadonlySet<number>;
  /** The dates the reader gives are not all true: they tell no order of the rows. */
  readonly orderUnknown?: boolean;
  /** ENG-06 FR 3: the printed date and time of a record, by record, where it has one (`momentsOf`). */
  readonly moments?: ReadonlyMap<number, string>;
  /** The date as an ISO calendar date. */
  readonly readDate: (cell: string) => CellReading<string>;
  /** An amount or a balance; the column lets the caller apply its direction. */
  readonly readFigure: (cell: string, column: number) => CellReading<Decimal>;
  readonly readState: (cell: string) => StateFact;
}
