// What the composed reading of the new engine takes and returns (ENG-08). Plain JSON on both sides: it crosses the
// isolated worker's boundary and a later step stores the answers. Money is a decimal string, never a number.
import type {
  Basis,
  Because,
  Breaks,
  DateOrder,
  DecimalMark,
  DirectionAnswer,
  RoleSet,
  StateMeaning,
} from "../../domain/engine/index.ts";
import type { Looks } from "../../domain/engine/status/looks.ts";

export interface EngineAccount {
  readonly id: string;
  readonly number?: string | null;
  readonly currency?: string | null;
  /** What the account holds: a card or a loan counts a debt. */
  readonly holds: "money" | "debt";
}

export interface EnginePrevious {
  readonly account: string | null;
  readonly currency: string | null;
  readonly closing: string | null;
  readonly lastDate: string | null;
  readonly rows: readonly { readonly date: string; readonly balance: string | null }[];
}

export interface EngineInput {
  /** ISO date. */
  readonly uploadedOn: string;
  readonly declaredEncoding?: string;
  readonly period?: readonly [string, string];
  readonly country?: string | null;
  /** The account of the app the person imports into. */
  readonly account: EngineAccount | null;
  /** ENG-05@engine FR 10: the account's currency the person chose; given, it stands for `account.currency`. */
  readonly chosenCurrency?: string | null;
  /** ENG-08@engine FR 4: the person is creating the account, which holds money; it has no id to be `account` yet. */
  readonly newAccountHolds?: "money";
  /** ENG-09@engine FR 3: account memory speaks of the direction, so one column with both signs is asked (ENG-03 FR 5). */
  readonly askSigns?: true;
  readonly previous?: EnginePrevious | null;
}

export interface EngineTableAnswers {
  readonly moneyOrDebt?: "money" | "debt";
  readonly roles?: RoleSet;
  readonly number?: DecimalMark;
  readonly states?: readonly { readonly value: string; readonly meaning: StateMeaning }[];
  readonly recordClasses?: readonly { readonly record: number; readonly value: string }[];
  readonly dateOrder?: DateOrder;
  readonly year?: number;
  readonly primaryDate?: number;
  readonly currency?:
    | { readonly kind: "one"; readonly code: string }
    | { readonly kind: "by-row"; readonly rest: string | null };
  readonly debited?: readonly {
    readonly record: number;
    readonly value: string;
    readonly rateDate?: string;
  }[];
  readonly direction?: readonly DirectionAnswer[];
  readonly feeIncluded?: boolean;
}

/** ENG-07@engine FR 12: the bank's balance as typed, exact decimal texts; `opening` only when no start is known. */
export interface EngineBalance {
  readonly closing: string;
  readonly opening?: string;
}

export interface EngineAnswers {
  readonly encoding?: string;
  readonly delimiter?: string;
  readonly accounts?: {
    readonly split?: "one" | "several";
    /** By block id: an account of the app or "skip". */
    readonly owners?: Readonly<Record<string, string>>;
  };
  /** «Рік правильний»: the years the file's `old-year` fields show; a list once there are several. */
  readonly oldYear?: number | readonly number[];
  readonly balance?: EngineBalance;
  /** By the first record of the table. */
  readonly tables?: Readonly<Record<string, EngineTableAnswers>>;
}

export interface EngineRejected {
  readonly code: string;
  readonly table: number | null;
  readonly field: string;
}

export interface EngineVariant {
  /** Merged into the answers given before, settles the field this way. */
  readonly answers: EngineAnswers;
  readonly reads?: readonly unknown[];
}

export interface EngineOpenField {
  readonly field: string;
  /** Null for a field of the file or of an account. */
  readonly table: number | null;
  /** The tables one field stands for. */
  readonly tables?: readonly number[];
  readonly block: number | null;
  /** Changes an amount, date, sign, currency, account or the number of operations (ENG-08 FR 8). */
  readonly blocks: boolean;
  readonly variants: readonly EngineVariant[];
  /** A record to show. */
  readonly example: number | null;
  readonly unshown: number;
  /** ENG-05@engine FR 10: the chosen currency against what the file proves: codes only. */
  readonly contradiction?: { readonly chosen: string; readonly file: readonly string[] };
}

export interface EngineOperation {
  readonly record: number;
  /** The number the old reading gives the same row. */
  readonly row: number;
  /** The words of the cells that are no date, amount or account: the description where no other reading has one. */
  readonly text: string | null;
  /** Digests of the cells, to check a text of the old reading against this row; never kept. */
  readonly cells?: readonly string[];
  readonly date: string | null;
  readonly amount: string | null;
  readonly fee: string | null;
  readonly balance: string | null;
  readonly currency: string | null;
  readonly original: unknown;
  /** IMP-02 FR 9: the amount's own column names `named`, the row would be in `row`: its currency is left open. */
  readonly columnCurrency?: {
    readonly named: string;
    readonly codes: readonly string[];
    readonly row: string;
  };
  readonly marks: readonly string[];
  readonly rateDate?: string;
  readonly pending?: true;
  readonly block: number | null;
}

/** ENG-06@engine FR 9: a row without a sum of the account whose purchase the caller may convert. */
export interface EngineByRateRow {
  readonly record: number;
  /** The operation's day; null where the row prints none. */
  readonly date: string | null;
  /** The purchase, signed as the sum of the account would be. */
  readonly amount: string;
  readonly currency: string;
  /** The account's currency. */
  readonly into: string;
}

/** How a column's values look: the vocabulary of account memory (ENG-09@engine FR 2). Null — not known. */
export interface EngineLook {
  readonly type: "date" | "number" | "text" | null;
  readonly dateOrder: "dmy" | "mdy" | "ymd" | null;
  readonly decimalMark: "." | "," | null;
  readonly signNotation: "minus" | "trailing-minus" | "parentheses" | "word" | "unsigned" | null;
}

/** A proven or a person's value and the columns (from 0) it is about. */
export interface EngineFact<V> {
  readonly value: V;
  readonly basis: "proof" | "person";
  readonly columns: readonly number[];
}

/**
 * What the file proves of one table (ENG-09@engine FR 12): codes and column numbers only, never content. An absent
 * entry is not proven.
 */
export interface EngineFacts {
  readonly amount?: EngineFact<"single" | "debit-credit">;
  readonly balance?: EngineFact<"printed" | "none">;
  readonly dateOrder?: EngineFact<"dmy" | "mdy" | "ymd">;
  /** `undistinguished`: the date columns are the same in all rows. */
  readonly primaryDate?: EngineFact<null> | { readonly undistinguished: true };
  readonly number?: EngineFact<"." | ",">;
  /**
   * Its columns are the amounts and, where its words are read, the column of direction words. Not told: a rule by type
   * words, which are content of the file, and one by marks of a column no role names.
   */
  readonly direction?: EngineFact<{ readonly rule: "as-marked" | "reversed" | "columns" }>;
  readonly fee?: EngineFact<"included" | "separate">;
}

export interface EngineTable {
  /** Absent where there is nothing to convert. */
  readonly byRate?: readonly EngineByRateRow[];
  readonly firstRecord: number;
  readonly columns: readonly {
    readonly column: number;
    readonly header: string | null;
    readonly role: string | null;
    readonly formatSign?: true;
    /**
     * How the role is known, shown on the card (ENG-06@engine FR 7). Of the role alone: a side that follows from a person's answer about money or debt may still say `proof` here, so
     * memory stores and compares `facts`. These, `look` and `facts` are absent in a reading stored before they were told.
     */
    readonly basis?: Basis;
    readonly because?: Because;
    readonly look?: EngineLook;
  }[];
  readonly facts?: EngineFacts;
  /**
   * Only what comes in is signed, by a plus. `as-marked` then says «unsigned is an expense», in a file without signs the
   * opposite: memory carries no answer about the table's sign from or to such a file (ENG-09@engine FR 2, FR 4).
   */
  readonly plusOnly?: true;
  /** ENG-03@engine FR 5: the direction was taken from the two signs of the column, not proven and not answered. */
  readonly bySign?: true;
  readonly roles: {
    readonly amount: RoleSet["amount"] | null;
    readonly balance: RoleSet["balance"];
    readonly date: number | null;
  };
  readonly operations: readonly EngineOperation[];
  /** ENG-05@engine FR 3: rows per currency of the currency columns not named as the account's: codes and counts only. */
  readonly purchaseCodes?: readonly { readonly code: string; readonly records: number }[];
  /** The records of the operations, oldest first; null when the order is not known. */
  readonly chronological: readonly number[] | null;
}

export interface EngineBlock {
  readonly id: number;
  /** The account's name as the file says it, masked; null — none is said. */
  readonly name: string | null;
  readonly last4: string | null;
  readonly sheets: readonly string[];
  readonly currency: string | null;
  readonly owner: { readonly value: string | null; readonly basis: string };
  /** Its owner is another account than the one the file was uploaded into. */
  readonly elsewhere?: true;
  readonly records: number;
  readonly marks: readonly string[];
  /** ENG-08@engine AC 12: its operations and unread rows, and one of them; absent in an older sealed reading. */
  readonly rows?: number;
  readonly example?: number | null;
}

export interface EngineGroup {
  readonly account: string | null;
  readonly currency: string | null;
  readonly status: string;
  readonly reason: string;
  readonly difference: { readonly kind: string; readonly value: string } | null;
  readonly review: readonly number[];
  /** The printed closing balance, as `GroupStatus.closing`. */
  readonly closing: string | null;
  /** The printed opening balance, as `GroupStatus.opening`. */
  readonly opening: string | null;
  /** As `GroupStatus.unreconciled` and `.checks`: the rows nothing proves and what was checked. */
  readonly unreconciled: readonly number[];
  readonly checks: readonly {
    readonly kind: string;
    readonly state: string;
    readonly unlinked: readonly number[];
  }[];
  /** IMP-17@engine FR 4, as `GroupStatus.breaks`; absent in an older sealed reading. */
  readonly breaks?: Breaks;
  /** As `GroupStatus.looks`; absent in an older sealed reading. */
  readonly looks?: Looks;
}

export interface EngineStatus {
  readonly status: string;
  readonly groups: readonly EngineGroup[];
  /** Records of operations no group counts: pending ones. */
  readonly outOfMovement: readonly number[];
}

export interface EngineReading {
  readonly engineVersion: string;
  /** Why the file is not read; every list below is then empty. */
  readonly refused: string | null;
  /** What a text file's records were cut by, answered or not (null: aligned columns); absent for a book. */
  readonly delimiter?: string | null;
  /** As `EngineChecks.numbering`. */
  readonly numbering?: "sheets";
  readonly tables: readonly EngineTable[];
  readonly open: readonly EngineOpenField[];
  readonly blocks: readonly EngineBlock[];
  /** While no table shows a reading: the one currency their currency columns say the account is in. */
  readonly unreadCurrency?: string;
  /**
   * ENG-05@engine FR 3: the currencies the file shows by a sign, a name or a cell format, to be offered first. An order
   * only, never a proof; absent where it shows none or shows two, and in an older sealed reading.
   */
  readonly currencyOrder?: readonly string[];
  /** ENG-08@engine FR 4: what may be answered about a sign of several accounts, answered or not. */
  readonly splitChoices?: readonly ("one" | "several")[];
  readonly skippedSheets: readonly { readonly name: string; readonly reason: string }[];
  readonly report: readonly {
    readonly record: number;
    /** As `EngineOperation.row`. */
    readonly row: number;
    /** The account of the line; null — it cannot be told. */
    readonly block: number | null;
    /**
     * Of a row in no operation: its words — the description cells of a row that may be one, with the digests as on an
     * operation, every cell of any other. An unplaced record no table reports is a line of class `unplaced`.
     */
    readonly text?: string | null;
    readonly cells?: readonly string[];
    readonly class: string;
    readonly reason: string;
    readonly marks: readonly string[];
  }[];
  /** Records that print money, or are operations, and are in no reading. */
  readonly unplaced: readonly number[];
  /** Records with U+FFFD: the text of the file lost a character there (ENG-01 FR 3). */
  readonly replaced: readonly number[];
  readonly rejected: readonly EngineRejected[];
  readonly status: EngineStatus;
  /** ENG-07@engine FR 12: what may be typed for the file now; absent or null — nothing. Set after the worker. */
  readonly balanceEntry?: "closing" | "closing-and-opening" | null;
  /** The typed balance the status stands on; `startConfirmed` — the start is printed or the statement before's. */
  readonly entered?: { readonly closing: string; readonly startConfirmed: boolean };
  readonly review: boolean;
}
