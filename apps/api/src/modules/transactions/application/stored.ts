import type { Money } from "@willowsum/domain-kernel";
import type { ManualField } from "./manual-field-names.ts";
import type { OneSidedMark, ReviewState, Split, TransactionStatus, TransferLink } from "../domain/index.ts";

/** A transaction as the module stores it (migrations/0001_transactions.sql, 0004_states_and_splits.sql, 0007_attributes.sql, 0008_review.sql, 0013_one_off.sql). */
export interface StoredTransaction {
  readonly id: string;
  readonly accountId: string;
  readonly subaccountId: string;
  /** Signed, in the account's currency. */
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
  /** FIN-03 FR 24: «Очікує» has no journal event until it is posted (FR 4). */
  readonly status: TransactionStatus;
  /** «imported» — a row of a statement file written by the apply of an import batch (IMP-01@PoC FR 11). */
  readonly source: "manual" | "imported";
  /** FIN-03 FR 16, FR 17: out of the list, the budget and the reports; a manual one (a duplicate) also leaves the balance, an imported one keeps its journal event. */
  readonly hidden: boolean;
  /** BUD-13 FR 6–8: the budget's view of the amount; null — not split. */
  readonly split: Split | null;
  /** FIN-03 FR 7: the transfer between own accounts it is a side of; null — none (domain/transfers.ts). */
  readonly transfer: TransferLink | null;
  /**
   * FIN-03 FR 11, FR 12: the transaction this one was merged into as its duplicate («Об'єднати»): hidden, without its own
   * journal event until «Роз'єднати»; null — not merged.
   */
  readonly mergedInto: string | null;
  /** BUD-13 FR 1: «Нотатка»; null — none. */
  readonly note: string | null;
  /** BUD-13 FR 2: the space's tags of the transaction (`tags`), in the order given; at most 20. */
  readonly tagIds: readonly string[];
  /**
   * BUD-06@PoC FR 8 «Одноразова витрата» (0013_one_off.sql): it stays in the fact of its period, but leaves the averages
   * (BUD-06 FR 4, BUD-02 «Створити за моїми витратами», BUD-05 «Подушка безпеки»).
   */
  readonly oneOff: boolean;
  /** BUD-12 FR 4, FR 8: «До розбору» — `queued`, its category `confirmed`, or null: never in the queue. */
  readonly review: ReviewState | null;
  readonly version: number;
  /** ISO 8601 UTC; set by the database. */
  readonly createdAt: string;
  /**
   * IMP-02@PoC FR 5 (#698): the bank's fee included in `amount` (the fee charged, positive, the amount's currency): the
   * journal event has the operation's main leg (`amount` + fee) and a separate fee leg. Absent — none (only an imported
   * row has one; it never changes).
   */
  readonly bankFee?: Money | null;
  /**
   * IMP-03@PoC FR 14, FR 22 (0018_one_sided_and_fee_category.sql): the one-sided transfer — flagged by the system,
   * marked «Це переказ» (out of income and expenses) or dismissed «Це не переказ»; null — none. Absent in a write —
   * kept as stored.
   */
  readonly oneSided?: OneSidedMark | null | undefined;
  /**
   * IMP-01@PoC FR 16 (0022_bank_status.sql): an imported row the bank marked «в обробці» (`processing`: posted, replaced
   * by the completed row of a later statement, reversed by a «Невдала» one), or the hidden record of such a reversal
   * (`failed`). Absent — none; written on insert only, never changed.
   */
  readonly bankStatus?: "processing" | "failed";
  /**
   * IMP-01 FR 16: the bank's text as imported, read with `bankStatus` only (so a replaced «в обробці» one tells the
   * person's own text from the bank's); absent otherwise.
   */
  readonly bankDescription?: string | null;
  /**
   * NFR-05@import FR 7 (0021_manual_fields.sql): the fields of an imported transaction a person changed by hand
   * (application/manual-fields.ts). Read only when there are any; absent in a write — kept as stored.
   */
  readonly manualFields?: readonly ManualField[] | undefined;
  /**
   * IMP-18@main-flows FR 1 (0024_sheet_fingerprint.sql): the fingerprint of the table row the transaction came from;
   * absent — none. A write that names it (a string, or null to clear it) sets it; one that leaves it out keeps it.
   */
  readonly sheetFingerprint?: string | null | undefined;
  /**
   * IMP-04@main-flows FR 6: with a fingerprint, whether a statement is a source too (a bank reference, or a twin with the
   * same fingerprint merged into it). Read with the fingerprint only; false — the row is from the table alone.
   */
  readonly statementSource?: boolean | undefined;
  /**
   * FIN-03@accounts FR 44 (0029_bank_conflict.sql): the bank's earlier version of a merged transaction, replaced by its
   * completed row. Read only when true; a write that leaves it out keeps it.
   */
  readonly superseded?: boolean | undefined;
  /** FIN-03@accounts FR 44: the person's amount and date the bank's completed row differs from. Written on insert only; an update keeps it. */
  readonly edited?: { readonly amount: Money | null; readonly date: string | null } | undefined;
  /** FIN-03@poc FR 24 (0033_merge_carried.sql). Read only when there is one; absent in a write — kept as stored. */
  readonly mergeCarried?: MergeCarried | null | undefined;
}

/** FIN-03@poc FR 24: what «Об'єднати» took from an «Очікує» row to the «Проведена» one `into`, and what it replaced. */
export interface MergeCarried {
  readonly into: string;
  readonly fields: readonly ("counterparty" | "description" | "note" | "oneOff" | "split")[];
  readonly tagIds: readonly string[];
  /** The fields `into` had marked as changed by hand before the merge (`manualFields`). */
  readonly byHand: readonly string[];
  /** The bank's own texts the carried ones replaced. */
  readonly counterparty: string | null;
  readonly description: string | null;
  /** The bank's texts of the completed row `into` has moved to (FIN-03@accounts FR 44): these are its own, not those above. */
  readonly completed?:
    { readonly counterparty: string | null; readonly description: string | null } | undefined;
}

/** The record of `t` when the row it is merged into, `from`, gives its place to `to` (FIN-03@accounts FR 44) or back. */
export const movedCarried = (
  t: StoredTransaction,
  from: string,
  to: string,
  completed?: MergeCarried["completed"],
) => (t.mergeCarried?.into === from ? { mergeCarried: { ...t.mergeCarried, into: to, completed } } : {});

/** IMP-04@main-flows FR 6: an imported transaction from the user's table alone — a statement row is merged into it. */
export const isTableOnly = (t: Pick<StoredTransaction, "source" | "sheetFingerprint" | "statementSource">) =>
  t.source === "imported" && t.sheetFingerprint != null && t.statementSource === false;

export type NewStoredTransaction = Omit<StoredTransaction, "createdAt">;
