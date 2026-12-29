// What the parts of this folder share (ENG-05@engine FR 5, 8, 9): the input of the accounts step and the marks of a file.
import type { Decimal } from "@willowsum/domain-kernel";

import type { RowOrder } from "../direction/chain.ts";
import type { RecordLedger } from "../ledger.ts";

/** A table of the file with what the balance check needs: the proven order of its rows and its printed ends. */
export interface AccountsTable {
  readonly headerRecords: readonly number[];
  readonly firstRecord: number;
  readonly lastRecord: number;
  /** Null when the dates do not tell which row is the oldest. */
  readonly order: RowOrder | null;
  readonly opening?: Decimal | null;
  readonly closing?: Decimal | null;
}

export interface AccountsInput {
  /** The records of all sheets, one sheet after another. */
  readonly cells: readonly (readonly string[])[];
  readonly ledger: Pick<RecordLedger, "records">;
  readonly sheets: readonly { readonly name: string; readonly start: number }[];
  readonly tables: readonly AccountsTable[];
  /** The currency of an operation, by its record, where a column or a cell prints one. */
  readonly currencies?: ReadonlyMap<number, string>;
  /** Rows of money not read: each gets the account of its place, and decides nothing about the accounts. */
  readonly waiting?: ReadonlySet<number>;
  /** Operations whose sum the app calculated at a rate: no balance chain is proven, broken or joined with them. */
  readonly calculated?: ReadonlySet<number>;
  /** Rows that are operations only once a sum is given for them: giving one moves no block's number. */
  readonly typable?: ReadonlySet<number>;
  /** The account of the app the person imports into. */
  readonly chosen?: {
    readonly id: string;
    readonly number?: string | null;
    readonly currency?: string | null;
  } | null;
}

export type FileMark =
  | "doubtful-account-column"
  | "too-many-accounts"
  | "several-numbers-in-line"
  | "account-line-after-rows"
  | "account-line-unread"
  | "currency-line-between-rows"
  | "columns-name-accounts"
  | "several-cards"
  | "headed-blocks";

export interface SkippedSheet {
  readonly sheet: number;
  readonly name: string;
  readonly reason: "sheet-empty" | "no-operations" | "rows-unread";
}
