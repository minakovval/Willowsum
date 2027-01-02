import { currencyInfo, Decimal, type Money } from "@willowsum/domain-kernel";
import {
  counterpartyText,
  descriptionText,
  isCalendarDay,
  reviewOnCreate,
  subaccountFor,
  type PostingAccount,
} from "../domain/index.ts";
import { transactionAuditValues, type HandOffDeps, type TransactionHandOff } from "./hand-off.ts";
import { isTableOnly, movedCarried, type NewStoredTransaction, type StoredTransaction } from "./stored.ts";
import { CARRIED_TO_POSTED, manualFieldList, type ManualField } from "./manual-fields.ts";

/**
 * The write of an import batch's rows (IMP-01@PoC FR 11, IMP-04@PoC FR 7, AC9; the apply step of module import-sessions,
 * parts a and b; #637, #654). One transaction of this module for the whole batch, in this order:
 *
 * 0. a waiter's place of the space (`IMPORT_WAITERS_MAX` at a time): none free — `ImportBusy`, nothing written;
 * 1. the import lock of each of the batch's accounts (in the order of their ids): two applies on one account — the same
 *    batch twice, or two batches — run one after the other, and the second plans with what the first wrote;
 * 2. the batch's write record (`import_writes`): found — this batch was written already (a retry after a crash, or a
 *    request at the same time): nothing is written, its counts come back; the attempt given up (`import_voids`, see
 *    `settleImport`) — `ImportWriteVoided`, nothing written;
 * 3. the accounts' state: unknown or closed — refused, nothing written;
 * 4. the caller's plan, file by file, reading the accounts' transactions in this same transaction (so a file of the
 *    batch is planned after the one before it is written: two copies of one file, or overlapping files, in one batch
 *    are duplicates), each row written once by its key (batch, file, row) and its link made with the other
 *    transaction locked in the order of ids (IMP-04 FR 5: a manual one merged into it; FR 6: a pending one merged
 *    into it);
 * 5. only then the accounts' money lock (accounts `lockAccounts`, which their closing, «Оновити залишок» and wallet
 *    removal take; #654: other writers of the account never wait for the plan) and their state again: closed meanwhile,
 *    or a wallet the rows went to removed — refused, everything rolled back. The rows are invisible to every other
 *    transaction until the commit, so a closing or a balance update that ran during the plan simply comes first;
 * 6. the write record with the plan's counts, the hand-off jobs (journal and audit, ARC-04 FR 2) and «Нова транзакція»
 *    (`transactions.created`, category rules), then commit.
 *
 * The journal follows each transaction's hand-off after the commit (right away for the first `HAND_OFF_NOW`, the
 * worker for the rest), as for every other change of this module.
 */

/** #654: at most this many applies of one space are in the write (one writing, the rest waiting for its locks). */
export const IMPORT_WAITERS_MAX = 4;

/** NFR-05@main-flows FR 1: the shape of a table row's fingerprint (the CHECK of 0024_sheet_fingerprint.sql). */
const SHEET_FINGERPRINT = /^[A-Za-z0-9:_-]{8,200}$/;
/** IMP-18@import FR 4: the shape of an operation's digest (the CHECK of 0030_operation_key.sql). */
const OPERATION_KEY = /^[0-9a-f]{64}$/;

/** One row of a statement file to create as a transaction. */
export interface ImportedRowInput {
  /** The batch file of module import-sessions. */
  readonly fileId: string;
  /** The row of the file, from 1. */
  readonly row: number;
  readonly accountId: string;
  /** Signed, in a currency of the account. */
  readonly amount: Money;
  readonly date: string;
  /** The bank's description as printed (masked by the caller); kept apart from the user's edits too. */
  readonly description: string | null;
  readonly counterparty: string | null;
  /**
   * IMP-05@main-flows FR 9: the date, amount and text as the file gave them, when a person typed over one of them before
   * the write; kept as the bank's (`bank_date`, `bank_amount`, `bank_description`), so a later import finds the row.
   */
  readonly asRead?: { readonly date: string; readonly amount: Money; readonly description: string | null };
  /** IMP-05@main-flows FR 9: the fields typed by hand — kept as the person's changes (`manual_fields`). */
  readonly typedFields?: readonly ("date" | "amount" | "description" | "counterparty")[];
  /** The balance after the operation as printed; null — none. */
  readonly balanceAfter: Money | null;
  /** IMP-02 FR 4: the original amount and currency before the bank's rate (signed as `amount`); null — none. */
  readonly original?: Money | null;
  /** IMP-02 FR 4: the bank's rate as printed, a positive decimal (`IMPORTED_RATE`); null — none. */
  readonly rate?: string | null;
  /** IMP-02 FR 4: the value date (YYYY-MM-DD); null — none. */
  readonly valueDate?: string | null;
  /** IMP-02 FR 4: the bank's reference of the operation (masked by the caller); null — none. */
  readonly reference?: string | null;
  /**
   * NFR-05@main-flows FR 1 (0024_sheet_fingerprint.sql): the fingerprint of the table row this row stands for, a hash of
   * letters, digits, `:`, `_`, `-` (8–200); kept apart from the bank's values. Null or absent — no table source.
   */
  readonly sheetFingerprint?: string | null;
  /** IMP-18@import FR 4 (0030_operation_key.sql): the SHA-256 (hex) of the bank's operation identifier; null — none. */
  readonly operationKey?: string | null;
  /** BUD-01 FR 4 (0019_bank_category.sql): the bank's own category as printed (masked by the caller); null — none. */
  readonly bankCategory?: string | null;
  /** BUD-01 FR 4: the merchant category code, four digits; null — none. */
  readonly mcc?: string | null;
  /**
   * BUD-01@main-flows FR 4, BUD-12@main-flows FR 1 (G6 part 2): the category of the space the user's own file names for the
   * row; the row is not put into «До розбору» and `transactions.created` carries it, so module categorization sets it with
   * the source «з файлу». Absent — none.
   */
  readonly fileCategoryId?: string;
  /**
   * BUD-12@main-flows FR 1 (G6 part 3): the row comes from the user's own table (a file with its category, subcategory or
   * transfer column) — never put into «До розбору», with or without a category. Absent — a statement row.
   */
  readonly fromTable?: boolean;
  /**
   * IMP-03@main-flows FR 1–3 (G6 part 3, 0026_table_transfer.sql): the table marked the row as a transfer; module
   * transfer-matching pairs it after the apply. Absent — not marked.
   */
  readonly tableTransfer?: boolean;
  /**
   * IMP-02 FR 5 (#698): the bank's fee included in `amount` — the fee charged, positive, in the amount's currency; the
   * journal event gets a separate fee leg (`bankFee`). Null or absent — none.
   */
  readonly fee?: Money | null;
  /**
   * IMP-04 FR 5 (#637 item 6, #658): this manual transaction is merged into the row. The row is the record that stays
   * (the bank's identifier, text, posting date and its journal event) and takes the manual one's note, tags and
   * «До розбору» state; the manual one is hidden with `mergedInto`, its event reversed («Роз'єднати» gives it back).
   * Its category is carried by module categorization (`transactions.import-merged`).
   */
  readonly mergeInto?: string;
  /**
   * IMP-04 FR 6: the row, posted, replaces this pending one of a previous import («замінено») — with the amount the
   * plan compared: the pending one is hidden, merged into the row (no journal event: it had none).
   */
  readonly replaces?: { readonly transactionId: string; readonly amount: Money };
  /**
   * IMP-01 FR 16 (owner, 2026-12-05): the bank marked the row «в обробці» — written posted (in the balance at once) with
   * this origin, so the completed row of a later statement replaces it (`replaces`) and a «Невдала» one reverses it
   * (`reverts`). Absent — none.
   */
  readonly bankStatus?: "processing";
  /**
   * IMP-01@engine FR 3 (new engine): a «в обробці» row written «Очікує» — no journal event, so the account's balance
   * does not move until the completed row replaces it. Read only with `bankStatus`; absent — posted.
   */
  readonly status?: "pending";
  /**
   * IMP-01 FR 16: the row is the bank's «Невдала» row of the operation this «в обробці» one was written for —
   * with the amount the plan compared. The row is written only as the hidden record of the reversal (`bankStatus`
   * `failed`, «Очікує»: no journal event), and the reversed one is merged into it: its event is reversed, so its amount
   * leaves the balance; the rollback of the batch gives it back.
   */
  readonly reverts?: {
    readonly transactionId: string;
    readonly amount: Money;
    /**
     * IMP-01@engine FR 3 (switch on): the reversed one may hold one manual transaction merged into it; that one is the
     * person's and is given back as its own. The rollback of the batch merges it again.
     */
    readonly releaseManual?: boolean;
  };
  /**
   * What happens when the link (`mergeInto` or `replaces`) cannot be made now — the other transaction changed since
   * the plan read it: `write` (the default) writes the row on its own, `skip` writes nothing. Either way the row is in
   * `ImportCreated.unlinked`.
   */
  readonly ifUnlinked?: "write" | "skip";
  /**
   * IMP-04@main-flows FR 7, AC12 (0025_doubtful_pairs.sql): the transactions of the account this row is a doubtful pair
   * with — a date beyond ±3 days, another amount, a refund, a transfer, several candidates. The row is written as a
   * transaction of its own beside them and each pair is stored for the person's decision (at most `DOUBTFUL_PER_ROW`).
   * A transaction that is hidden, merged, or not in the account when the row is written is not stored.
   */
  readonly doubtful?: readonly DoubtfulLink[];
}

/** The most doubtful pairs stored for one row. */
export const DOUBTFUL_PER_ROW = 10;

export const DOUBT_REASONS = ["date", "amount", "ambiguous", "refund", "transfer"] as const;
export type DoubtReason = (typeof DOUBT_REASONS)[number];

/** A transaction a new row is a doubtful pair with, and why. */
export interface DoubtfulLink {
  readonly with: string;
  readonly reason: DoubtReason;
}

/** What `ImportPlanContext.create` did beyond writing each row once. */
export interface ImportCreated {
  /** The rows (file, row) whose `mergeInto`, `replaces` or `reverts` was not made. */
  readonly unlinked: readonly { readonly fileId: string; readonly row: number }[];
  /**
   * IMP-04@main-flows FR 4 (#1798): the table rows not written because another row of the space already stands for
   * their fingerprint — with that row (`of`) and its batch, so the caller reports a duplicate, never a written row.
   */
  readonly held: readonly {
    readonly fileId: string;
    readonly row: number;
    readonly of: string;
    readonly ofBatchId: string | null;
  }[];
}

export type ImportWriteIssue =
  | "account-not-found"
  | "account-closed"
  | "account-changed"
  | "currency"
  | "amount"
  | "date"
  | "text"
  | "file-not-in-batch";

/** A row or account the write cannot take; the whole write is rolled back, nothing written. */
export class ImportWriteRefused extends Error {
  readonly issue: ImportWriteIssue;
  readonly accountId: string;
  readonly fileId: string | null;
  readonly row: number | null;

  constructor(issue: ImportWriteIssue, at: { accountId: string; fileId?: string; row?: number }) {
    super(`Import write refused: ${issue}`);
    this.name = "ImportWriteRefused";
    this.issue = issue;
    this.accountId = at.accountId;
    this.fileId = at.fileId ?? null;
    this.row = at.row ?? null;
  }
}

/** The attempt was given up (`settleImport`) before it wrote: nothing written; the caller's batch is not «applying». */
export class ImportWriteVoided extends Error {
  constructor() {
    super("The attempt to write the import batch was given up");
    this.name = "ImportWriteVoided";
  }
}

/** #654: `IMPORT_WAITERS_MAX` applies of the space are in the write already; nothing written, try again. */
export class ImportBusy extends Error {
  constructor() {
    super("Too many imports of the space at once");
    this.name = "ImportBusy";
  }
}

/** The plan of the batch as the caller runs it inside the write's transaction. */
export interface ImportPlanContext {
  /** The accounts' transactions as module duplicate-matching reads them (`ImportCandidates`), in this transaction. */
  readonly candidates: {
    page(
      householdId: string,
      query: {
        readonly accountId: string;
        readonly from: string;
        readonly to: string;
        readonly limit: number;
        readonly after?: { readonly date: string; readonly id: string };
      },
    ): Promise<readonly ImportCandidateRow[]>;
  };
  /** FR 4 (#655): the batch's account is a credit card (accounts' kind «credit-card», as read in step 3). */
  creditCard(accountId: string): boolean;
  /**
   * Writes these rows now (each once by its key) and their links; the next file's plan sees them. `progress` is told how
   * many of `rows` are handled (before each row and at the end); a throw gives up the write. Nothing is committed yet.
   */
  create(rows: readonly ImportedRowInput[], progress?: (handled: number) => void): Promise<ImportCreated>;
}

/** A transaction of the account as the plan reads it (the same as the public `ImportCandidate`). */
export interface ImportCandidateRow {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly description: string | null;
  readonly balanceAfter: Money | null;
  readonly status: "posted" | "pending";
  readonly source: "manual" | "imported";
  readonly importBatchId: string | null;
  /** The file and its row it was imported from; absent — a manual one. */
  readonly importRow?: { readonly fileId: string; readonly row: number };
  readonly hidden: boolean;
  readonly transfer: boolean;
  readonly matched: boolean;
  /** Merged into another transaction (an imported one: a replaced pending one). */
  readonly merged: boolean;
  /** IMP-01 FR 16 (0022_bank_status.sql): the bank's status it was written with; absent — none. */
  readonly bankStatus?: "processing" | "failed";
  /** IMP-18@main-flows FR 3: when it was recorded (ISO instant). */
  readonly createdAt?: string;
}

export interface ImportWriteInput {
  readonly batchId: string;
  /** The caller's attempt of applying the batch (one id for every request that joins it). */
  readonly attemptId: string;
  readonly actorId: string;
  /** Every account the batch's files write to. */
  readonly accountIds: readonly string[];
  /** The batch's files, in their order; a row of another file is refused. */
  readonly fileIds: readonly string[];
  /**
   * IMP-02@main-flows FR 3, AC3 (G14 part 2): the currencies the person decided to add to an existing account («+ додати
   * ще валюту»), by account id; a single-currency account takes a wallet only for a currency listed here.
   */
  readonly addCurrencies?: Readonly<Record<string, readonly string[]>>;
  /**
   * IMP-16 FR 7 (`restoreImport`): the rows are written into a batch written before, after the rollback of the batch
   * they were skipped as duplicates of — no write record is made, the batch's earlier one is the proof it was written.
   */
  readonly restore?: boolean;
}

/** `restoreImport`: the batch was never written (its apply was given up or not finished): nothing to add to it. */
export class ImportNotWritten extends Error {
  constructor() {
    super("The import batch has no write to add rows to");
    this.name = "ImportNotWritten";
  }
}

/** The counts the plan returns (names `[a-z-]`, whole numbers ≥ 0; the caller checks them). */
export type ImportCounts = Readonly<Record<string, number>>;

export interface ImportWriteResult {
  /** False — the batch was written before (by an earlier or a concurrent request): nothing was written now. */
  readonly first: boolean;
  readonly counts: ImportCounts;
  /** The transactions created now (0 when not `first`). */
  readonly created: number;
}

/** FR 5 (#658): a manual transaction (`duplicateId`) merged into the bank's (`transactionId`) by this write. */
export interface ImportMerge {
  readonly transactionId: string;
  readonly duplicateId: string;
  /** The manual one's row version the merge wrote (`transactions.import-merged`). */
  readonly mergeVersion: number;
  /** FIN-03@accounts FR 44: the bank's earlier row the manual one was merged into, replaced now by `transactionId`. */
  readonly supersededId?: string;
}

export interface ImportedRow extends NewStoredTransaction {
  readonly importBatchId: string;
  readonly importFileId: string;
  readonly importRow: number;
  readonly bankDescription: string | null;
  /** IMP-05@main-flows FR 9: the file's date and amount of a typed row; absent — the row's own. */
  readonly bankDate?: string;
  readonly bankAmount?: Money;
  readonly balanceAfter: Money | null;
  /** IMP-02 FR 4 (0014_bank_fields.sql): what the statement row printed besides the amount. */
  readonly original: Money | null;
  readonly rate: string | null;
  readonly valueDate: string | null;
  readonly reference: string | null;
  /** NFR-05@main-flows FR 1: the fingerprint of the table row (0024); null — none. */
  readonly sheetFingerprint: string | null;
  /** IMP-18@import FR 4: the digest of the bank's operation identifier (0030); null — none. */
  readonly operationKey: string | null;
  /** IMP-03@main-flows FR 1–3 (0026_table_transfer.sql): the user's table marked the row as a transfer. */
  readonly tableTransfer: boolean;
  /** BUD-01 FR 4 (0019_bank_category.sql): the bank's category and the merchant category code of the row. */
  readonly bankCategory: string | null;
  readonly mcc: string | null;
}

export interface ImportWriteTx {
  /** Step 0: a waiter's place of the space until the transaction ends; false — none free. */
  enterImport(householdId: string): Promise<boolean>;
  /** Step 1: the import lock of each account until the transaction ends. */
  lockImport(householdId: string, accountIds: readonly string[]): Promise<void>;
  /**
   * IMP-04@main-flows FR 4 (#1705, #1798): the space's lock of table fingerprints (the one an apply of «Порівняння з
   * таблицею» takes) until the transaction ends; taken once by every write, right after the import lock and before any
   * row's lock of any of its files.
   */
  lockFingerprints(householdId: string): Promise<void>;
  /** IMP-04@main-flows FR 4: the row of the space (not rolled back) that already stands for the fingerprint, if any. */
  fingerprintHolder(
    householdId: string,
    fingerprint: string,
  ): Promise<{ readonly id: string; readonly batchId: string | null } | null>;
  /** Step 2: the counts of the batch's earlier write; null — not written. */
  written(householdId: string, batchId: string): Promise<ImportCounts | null>;
  /** IMP-16 FR 7: the batch is rolled back (its rollback record exists). */
  rolledBack(householdId: string, batchId: string): Promise<boolean>;
  /** Step 2: the attempt was given up. */
  voided(householdId: string, batchId: string, attemptId: string): Promise<boolean>;
  /** `settleImport`: the attempt given up (once). */
  voidAttempt(householdId: string, batchId: string, attemptId: string, at: Date): Promise<void>;
  lockAccounts(householdId: string, accountIds: readonly string[]): Promise<void>;
  /** The row unless the batch's file row is written already (then null). */
  insertImported(householdId: string, row: ImportedRow): Promise<StoredTransaction | null>;
  /**
   * IMP-04@main-flows AC12: stores the doubtful pair of the new row `newId` with `link.with` (one shown transaction of
   * `accountId`, not merged; otherwise nothing is stored). The amount difference of an `amount` pair is read from the two
   * rows (the second's minus the first's, in the order of their ids). True when stored.
   */
  insertDoubtful(
    householdId: string,
    pair: {
      readonly newId: string;
      readonly otherId: string;
      readonly accountId: string;
      readonly reason: DoubtReason;
      readonly batchId: string;
    },
  ): Promise<boolean>;
  /** IMP-04 FR 5, FR 6: the other transaction of a link, locked until the transaction ends (as a merge locks it). */
  lock(householdId: string, id: string): Promise<StoredTransaction | null>;
  /** The transaction as it is now (read after its lock, in this transaction). */
  find(householdId: string, id: string): Promise<StoredTransaction | null>;
  update(householdId: string, row: NewStoredTransaction): Promise<StoredTransaction>;
  /** The transactions merged into `id`. */
  duplicatesOf(householdId: string, id: string): Promise<string[]>;
  recordWrite(
    householdId: string,
    batchId: string,
    counts: ImportCounts,
    actorId: string,
    at: Date,
  ): Promise<void>;
  enqueueHandOff(householdId: string, handOff: TransactionHandOff): Promise<void>;
  publishCreated(householdId: string, transactionId: string, fileCategoryId?: string): Promise<void>;
  /** FR 5 (#658): «Злито з імпортом» (`transactions.import-merged`) in the outbox, in this transaction. */
  publishImportMerged(
    householdId: string,
    merge: ImportMerge & { readonly actorAccountId: string },
  ): Promise<void>;
  /**
   * #658: the row locked without waiting: «busy» — another transaction holds it (no link is made, so a lock is never
   * waited for out of the order of ids); null — no such row.
   */
  tryLock(householdId: string, id: string): Promise<StoredTransaction | null | "busy">;
  candidates: ImportPlanContext["candidates"];
}

export interface ImportWriteDeps {
  readonly accounts: HandOffDeps["accounts"];
  /**
   * IMP-02 FR 2, AC1: gives a multi-currency account the wallets its rows need (accounts' `WalletProvisioner`; another
   * database, no shared transaction — see `writeImport`). Without it a row in a currency the account has no wallet for
   * is refused («Валюта не відповідає рахунку»).
   */
  readonly wallets?: {
    ensureWallets(
      householdId: string,
      actorAccountId: string,
      accountId: string,
      currencies: readonly string[],
      /** IMP-02@main-flows FR 3 (G14 part 2): the currencies a single-currency account may take (the person's decision). */
      added?: readonly string[],
    ): Promise<PostingAccount | null>;
  };
  readonly newId: () => string;
  readonly now: () => Date;
}

/**
 * The bank's text as an imported transaction keeps it: NFC, the column's length (1 000 code points for the description,
 * 200 for the counterparty and the reference) and then the form's rule (the reference's — the counterparty's); null —
 * none; undefined — a text the rule refuses (a control or a direction mark). Pure: the caller's plan compares the same
 * text the row stores (#654: a long description is clipped the same way in both, so an overlapping statement finds its
 * rows).
 */
export function importedText(value: string | null, field: "description" | "counterparty" | "reference") {
  if (value === null) return null;
  const max = field === "description" ? 1000 : 200;
  const clipped = [...value.normalize("NFC")].slice(0, max).join("");
  return field === "description" ? descriptionText(clipped) : counterpartyText(clipped);
}

/**
 * BUD-01 FR 4: the bank's own category as an imported transaction keeps it — NFC, one line, at most 100 code points;
 * null — none or no text. Pure; never refuses the row (the category is no part of the money written).
 */
export function importedBankCategory(value: string | null): string | null {
  if (value === null) return null;
  const text = [...value.normalize("NFC").replace(/[\p{Cc}\p{Cf}]/gu, " ")]
    .slice(0, 100)
    .join("")
    .trim()
    .replace(/\s+/gu, " ");
  return text === "" ? null : text;
}

/** BUD-01 FR 4: a merchant category code as kept — exactly four digits; null — none or not a code. Pure. */
export function importedMcc(value: string | null): string | null {
  return value !== null && /^\d{4}$/.test(value) ? value : null;
}

/**
 * IMP-02 FR 4: the bank's rate as an imported transaction keeps it (`exchange_rate numeric(38, 18)`): a positive decimal
 * with at most 18 decimals and 20 integer digits, as plain text; null — none or one the column cannot hold (the rate is
 * no part of the money written). Pure.
 */
export function importedRate(value: string | null): string | null {
  if (value === null || !/^\d+(\.\d+)?$/.test(value)) return null;
  const rate = new Decimal(value);
  if (rate.isZero() || rate.decimalPlaces() > 18 || rate.gte("1e20")) return null;
  return rate.toFixed();
}

/**
 * IMP-02 FR 4 (#696): the value date as an imported transaction keeps it — a calendar day the books take (from
 * 1900-01-01, as every date of a transaction); null — none or one they do not take (it is no part of the money written,
 * so it never refuses the row). Pure.
 */
export function importedValueDate(value: string | null): string | null {
  return value !== null && isCalendarDay(value) ? value : null;
}

export async function writeImport(
  deps: ImportWriteDeps,
  tx: ImportWriteTx,
  householdId: string,
  input: ImportWriteInput,
  plan: (context: ImportPlanContext) => Promise<ImportCounts>,
): Promise<
  ImportWriteResult & {
    readonly handOffs: readonly TransactionHandOff[];
    readonly merges: readonly ImportMerge[];
  }
> {
  const accountIds = [...new Set(input.accountIds.map((id) => id.toLowerCase()))].sort();
  if (!(await tx.enterImport(householdId))) throw new ImportBusy();
  await tx.lockImport(householdId, accountIds);
  const earlier = await tx.written(householdId, input.batchId);
  if (input.restore) {
    // IMP-16 FR 7: only into a batch written, and not rolled back meanwhile (its rollback holds this same lock).
    if (!earlier) throw new ImportNotWritten();
    if (await tx.rolledBack(householdId, input.batchId))
      return { first: false, counts: earlier, created: 0, handOffs: [], merges: [] };
  } else {
    if (earlier) return { first: false, counts: earlier, created: 0, handOffs: [], merges: [] };
    if (await tx.voided(householdId, input.batchId, input.attemptId)) throw new ImportWriteVoided();
  }
  // IMP-04@main-flows FR 4 (#1798): a table row's fingerprint is checked and written under the space's lock of
  // fingerprints. One lock step for the whole write (all its files, a restore too), before any row's lock: the order of
  // an apply of the comparison («Взяти»: fingerprints, then rows), so the two never wait for each other in a cycle, and
  // two imports of one sheet at once never both insert. A rollback takes no fingerprint lock.
  await tx.lockFingerprints(householdId);
  const readAccounts = async () => {
    const found = new Map<string, PostingAccount>();
    for (const accountId of accountIds) {
      const account = await deps.accounts.postingAccount(householdId, accountId);
      // Another space's account and an unknown one answer the same (П-5).
      if (!account) throw new ImportWriteRefused("account-not-found", { accountId });
      if (account.status === "closed") throw new ImportWriteRefused("account-closed", { accountId });
      found.set(accountId, account);
    }
    return found;
  };
  const accounts = await readAccounts();
  const files = new Set(input.fileIds);
  const decided = new Map(
    Object.entries(input.addCurrencies ?? {}).map(([id, list]) => [id.toLowerCase(), list] as const),
  );
  const handOffs: TransactionHandOff[] = [];
  // The wallet each (account, currency) of the rows went to: checked again under the money lock (step 5).
  const wallets = new Map<string, { accountId: string; currency: string; subaccountId: string }>();
  let created = 0;
  const merges: ImportMerge[] = [];
  // #658: the link rows are locked in the order of their ids (as «Об'єднати» locks its two), each until the commit. One
  // whose id is below a row held already is never waited for: taken only if free, else no link.
  let highest = "";
  const held = new Set<string>();
  const busy = new Set<string>();
  const lockLinks = async (ids: readonly string[]) => {
    for (const id of [...new Set(ids.map((i) => i.toLowerCase()))].sort()) {
      if (held.has(id) || busy.has(id)) continue;
      if (id > highest) {
        await tx.lock(householdId, id);
        highest = id;
        held.add(id);
      } else if ((await tx.tryLock(householdId, id)) === "busy") busy.add(id);
      else held.add(id);
    }
  };
  const handOff = async (
    action: "create" | "merge" | "update" | "unmerge",
    before: StoredTransaction | null,
    after: StoredTransaction,
  ) => {
    const h: TransactionHandOff = {
      transactionId: after.id,
      actorAccountId: input.actorId,
      action,
      version: after.version,
      audit: transactionAuditValues(action, before, after),
    };
    await tx.enqueueHandOff(householdId, h);
    handOffs.push(h);
  };
  const create = async (
    rows: readonly ImportedRowInput[],
    progress?: (handled: number) => void,
  ): Promise<ImportCreated> => {
    const unlinked: { fileId: string; row: number }[] = [];
    const heldRows: { fileId: string; row: number; of: string; ofBatchId: string | null }[] = [];
    await lockLinks(
      rows.flatMap((r) => {
        const id = r.mergeInto ?? r.replaces?.transactionId ?? r.reverts?.transactionId;
        return id === undefined ? [] : [id];
      }),
    );
    for (const [index, r] of rows.entries()) {
      progress?.(index);
      const at = { accountId: r.accountId, fileId: r.fileId, row: r.row };
      if (!files.has(r.fileId)) throw new ImportWriteRefused("file-not-in-batch", at);
      let account = accounts.get(r.accountId.toLowerCase());
      if (!account) throw new ImportWriteRefused("account-not-found", at);
      let subaccount = subaccountFor(account, r.amount.currency);
      // #1802 (sec1809): the restore of skipped rows makes only a wallet the rolled-back batch recorded (`addCurrencies`),
      // never another currency of a multi-currency account — that one would have no record and outlive the cancel.
      const mayGrow =
        !input.restore || (decided.get(account.accountId.toLowerCase()) ?? []).includes(r.amount.currency);
      if (subaccount === "currency_mismatch" && deps.wallets && mayGrow) {
        // IMP-02 FR 2: a wallet for the new currency, made when the batch is applied (before the money lock, step 5;
        // the account's own transaction: a currency it has already adds nothing, so a retry is safe). A single-currency
        // account, a closed one — the same refusal as without it.
        const grown = await deps.wallets.ensureWallets(
          householdId,
          input.actorId,
          account.accountId,
          [r.amount.currency],
          decided.get(account.accountId.toLowerCase()) ?? [],
        );
        if (grown !== null) {
          accounts.set(r.accountId.toLowerCase(), grown);
          account = grown;
          subaccount = subaccountFor(account, r.amount.currency);
        }
      }
      if (subaccount === "currency_mismatch") throw new ImportWriteRefused("currency", at);
      // Money is exact: no more decimals than the currency has, never zero (nothing moved).
      if (r.amount.isZero() || r.amount.amount.decimalPlaces() > currencyInfo(r.amount.currency).minorUnits)
        throw new ImportWriteRefused("amount", at);
      if (r.balanceAfter && r.balanceAfter.currency !== r.amount.currency)
        throw new ImportWriteRefused("amount", at);
      if (!isCalendarDay(r.date)) throw new ImportWriteRefused("date", at);
      // IMP-02 FR 4: the statement's other figures as the caller read them, never a part of the money moved.
      const original = r.original ?? null;
      const rate = r.rate ?? null;
      const valueDate = r.valueDate ?? null;
      if (rate !== null && importedRate(rate) !== rate) throw new ImportWriteRefused("amount", at);
      // IMP-02 FR 5: a fee in the amount's currency, charged (positive), exact, and not all of the amount.
      const fee = r.fee ?? null;
      if (
        fee !== null &&
        (fee.currency !== r.amount.currency ||
          fee.isZero() ||
          fee.isNegative() ||
          fee.amount.decimalPlaces() > currencyInfo(fee.currency).minorUnits ||
          r.amount.plus(fee).isZero())
      )
        throw new ImportWriteRefused("amount", at);
      if (valueDate !== null && !isCalendarDay(valueDate)) throw new ImportWriteRefused("date", at);
      wallets.set(`${account.accountId}/${r.amount.currency}`, {
        accountId: account.accountId.toLowerCase(),
        currency: r.amount.currency,
        subaccountId: subaccount.subaccountId,
      });
      const description = importedText(r.description, "description");
      const counterparty = importedText(r.counterparty, "counterparty");
      const reference = importedText(r.reference ?? null, "reference");
      if (description === undefined || counterparty === undefined || reference === undefined)
        throw new ImportWriteRefused("text", at);
      const sheetFingerprint = r.sheetFingerprint ?? null;
      if (sheetFingerprint !== null && !SHEET_FINGERPRINT.test(sheetFingerprint))
        throw new ImportWriteRefused("text", at);
      const operationKey = r.operationKey ?? null;
      if (operationKey !== null && !OPERATION_KEY.test(operationKey))
        throw new ImportWriteRefused("text", at);
      // A table row whose fingerprint another row of the space stands for already (a concurrent import of the same
      // sheet, committed first): not written twice.
      if (sheetFingerprint !== null && r.mergeInto === undefined) {
        const holder = await tx.fingerprintHolder(householdId, sheetFingerprint);
        if (holder !== null) {
          heldRows.push({ fileId: r.fileId, row: r.row, of: holder.id, ofBatchId: holder.batchId });
          continue;
        }
      }
      // IMP-04 FR 5, FR 6: the other side of the link, locked above and checked as it is now (a change since the plan
      // read it, or a row another transaction holds out of order — no link: the row is written on its own, or not at
      // all, as the caller asked).
      const linkId = (r.mergeInto ?? r.replaces?.transactionId ?? r.reverts?.transactionId)?.toLowerCase();
      let other: StoredTransaction | null = null;
      let released: StoredTransaction | null = null;
      if (linkId !== undefined) {
        const found = held.has(linkId) ? await tx.find(householdId, linkId) : null;
        // FIN-03@accounts FR 44: a replaced one may be merged already; its duplicates move to the completed row.
        const merged =
          found !== null && r.replaces === undefined ? await tx.duplicatesOf(householdId, found.id) : [];
        if (merged.length === 1 && r.reverts?.releaseManual) {
          await lockLinks(merged);
          if (busy.has(merged[0]!.toLowerCase())) throw new ImportBusy();
          const own = await tx.find(householdId, merged[0]!);
          if (own?.source === "manual") released = own;
        }
        const fits =
          found !== null &&
          found.accountId.toLowerCase() === account.accountId.toLowerCase() &&
          found.subaccountId === subaccount.subaccountId &&
          found.mergedInto === null &&
          found.transfer === null &&
          (r.mergeInto !== undefined
            ? (r.sheetFingerprint != null
                ? // IMP-04@main-flows FR 6: a table row onto a statement transaction no table is merged into yet;
                  // IMP-18@main-flows AC3: or onto a manual one, which is merged into the table's row (FR 5).
                  (found.source === "imported" &&
                    found.statementSource !== false &&
                    found.sheetFingerprint == null &&
                    found.bankStatus === undefined) ||
                  (found.source === "manual" && found.split === null)
                : (found.source === "manual" && found.split === null) || isTableOnly(found)) &&
              found.status === "posted" &&
              !found.hidden &&
              found.amount.equals(r.amount)
            : r.reverts !== undefined
              ? // IMP-01 FR 16: only a «в обробці» one (posted or «Очікує»), still with the amount the plan compared.
                found.source === "imported" &&
                found.bankStatus === "processing" &&
                found.amount.equals(r.reverts.amount)
              : found.source === "imported" &&
                // FR 6; IMP-01 FR 16: a «в обробці» one is posted (owner, 2026-12-05) and replaced the same way.
                (found.status === "pending" || found.bankStatus === "processing") &&
                found.amount.equals(r.replaces!.amount)) &&
          (merged.length === 0 || released !== null);
        if (fits) other = found;
        else {
          unlinked.push({ fileId: r.fileId, row: r.row });
          if (r.ifUnlinked === "skip") continue;
        }
      }
      // FR 5: the manual one merged into this row, which takes its note, tags and «До розбору» state.
      const ontoStatement =
        other !== null &&
        r.mergeInto !== undefined &&
        r.sheetFingerprint != null &&
        other.source === "imported";
      const manual = other !== null && r.mergeInto !== undefined && !ontoStatement ? other : null;
      // IMP-04@main-flows FR 6: the table's transaction a statement row is merged with — its values go on to the row
      // (fingerprint, split, note, tags) and are given back by «Роз'єднати»; they are not changes by hand.
      const table = manual !== null && isTableOnly(manual) ? manual : null;
      // IMP-01 FR 16: the «в обробці» one this «Невдала» row reverses.
      const reversed = other !== null && r.reverts !== undefined ? other : null;
      // BUD-12 EC 3: the pending row the user split and the bank posted with another amount — its split goes on to the
      // posted row, marked «потребує перегляду» (as a change of the amount of a split does, BUD-01 FR 6); the row is in
      // «До розбору» like every imported one.
      const replaced =
        other !== null && manual === null && reversed === null && !ontoStatement ? other : null;
      // IMP-01 FR 16, NFR-05: a «в обробці» one replaced by its completed row was in the lists already — the person's
      // text, note, tags and «Одноразова витрата» go on to the posted row (the amount and date are the bank's).
      const processing = replaced?.bankStatus === "processing" ? replaced : null;
      // FIN-03@accounts FR 44: what was merged into the replaced one (by «Об'єднати» or an import), locked to move on.
      const moving = replaced ? await tx.duplicatesOf(householdId, replaced.id) : [];
      await lockLinks(moving);
      // Another writer holds one: the whole write is tried again, never a second copy of the operation.
      if (moving.some((id) => busy.has(id.toLowerCase()))) throw new ImportBusy();
      // FR 44, edge case 3: the amount or date the person set by hand that the bank's completed row changes — a conflict
      // in «До розбору»; the money stays the bank's posting (NFR-05@import FR 7).
      const byPerson = new Set(moving.length > 0 ? (replaced!.manualFields ?? []) : []);
      // An open conflict of an earlier version goes on: the values are still the person's (a confirmed one has ended).
      const open = moving.length > 0 && replaced!.review === "queued" ? replaced!.edited : undefined;
      const mine = {
        amount: byPerson.has("amount") ? replaced!.amount : (open?.amount ?? null),
        date: byPerson.has("date") ? replaced!.date : (open?.date ?? null),
      };
      const edited = {
        amount: mine.amount !== null && !mine.amount.equals(r.amount) ? mine.amount : null,
        date: mine.date !== r.date ? mine.date : null,
      };
      const conflict = edited.amount !== null || edited.date !== null;
      const split =
        replaced?.split != null
          ? {
              ...replaced.split,
              needsReview: replaced.split.needsReview || !replaced.amount.equals(r.amount),
            }
          : null;
      // NFR-05@import FR 7: the bank's data never overwrites a person's change — the fields changed by hand on the pending
      // row it replaces go on to the posted row (CARRIED_TO_POSTED; the money fields are the bank's posting), and the
      // note, tags and «Одноразова витрата» a manual one brings are the person's too.
      const byHand = new Set(
        replaced
          ? (replaced.manualFields ?? []).filter((f) => CARRIED_TO_POSTED.includes(f))
          : manual && !table
            ? [
                ...(manual.note !== null ? (["note"] as const) : []),
                ...(manual.tagIds.length > 0 ? (["tags"] as const) : []),
                ...(manual.oneOff ? (["oneOff"] as const) : []),
              ]
            : [],
      );
      const kept = (field: ManualField) => replaced !== null && byHand.has(field);
      // IMP-05@main-flows FR 9: what was typed for this write is the person's latest word, and the file's values are
      // kept beside it.
      const typed = new Set<ManualField>(r.typedFields ?? []);
      const asRead = r.asRead;
      const bankDescription = asRead ? importedText(asRead.description, "description") : description;
      if (bankDescription === undefined) throw new ImportWriteRefused("text", at);
      // FR 7 (owner, 2026-12-05; #1249): the person changed the pending row by hand — any field on its list, the money
      // fields too (they are not carried: the posting's money is the bank's, but an amount-only correction is a change).
      const changedByHand = (replaced?.manualFields ?? []).length > 0;
      let row = await tx.insertImported(householdId, {
        id: deps.newId(),
        accountId: account.accountId,
        subaccountId: subaccount.subaccountId,
        amount: r.amount,
        date: r.date,
        counterparty:
          kept("counterparty") && !typed.has("counterparty") ? replaced!.counterparty : counterparty,
        // IMP-01 FR 16: the person's own text of a replaced «в обробці» one (one they changed) stays too.
        description: typed.has("description")
          ? description
          : kept("description")
            ? replaced!.description
            : processing !== null &&
                processing.description !== null &&
                processing.description !== processing.bankDescription
              ? processing.description
              : description,
        // IMP-01 FR 16: the record of a reversal is «Очікує» (no journal event) and hidden.
        status: reversed || (r.status === "pending" && r.bankStatus === "processing") ? "pending" : "posted",
        source: "imported",
        hidden: reversed !== null,
        split: table?.split ?? split,
        transfer: null,
        // IMP-04@main-flows FR 6: the row of a table merged onto a statement transaction is written as its hidden twin.
        mergedInto: null,
        // IMP-01 FR 16: a replaced «в обробці» one was in the lists already — its note, tags and «Одноразова витрата» go on.
        note: kept("note") ? replaced!.note : ((manual ?? processing)?.note ?? null),
        tagIds: kept("tags") ? replaced!.tagIds : ((manual ?? processing)?.tagIds ?? []),
        // BUD-06 FR 8: a manual one merged into the bank's row keeps its «Одноразова витрата» there.
        oneOff: kept("oneOff") ? replaced!.oneOff : ((manual ?? processing)?.oneOff ?? false),
        manualFields: manualFieldList(new Set([...byHand, ...typed])),
        // BUD-12 FR 8: an imported transaction goes into «До розбору»; one a manual one is merged into keeps that one's
        // state (its category is the user's); a replaced «в обробці» one's state goes on; the record of a reversal is
        // never in it.
        // NFR-05@import FR 7 (owner, 2026-12-05): a pending row a person reviewed and changed keeps its confirmation when the
        // bank's amount is the one the person corrected; another amount — «потребує перегляду», which for a row without a
        // split is its return into «До розбору» (a split has its own mark above).
        review: conflict
          ? "queued"
          : manual
            ? manual.review
            : processing
              ? processing.review
              : reversed
                ? null
                : replaced !== null &&
                    replaced.review === "confirmed" &&
                    changedByHand &&
                    replaced.amount.equals(r.amount)
                  ? "confirmed"
                  : reviewOnCreate({
                      importedFromStatement: r.fileCategoryId === undefined && r.fromTable !== true,
                    }),
        version: 1,
        importBatchId: input.batchId,
        importFileId: r.fileId,
        importRow: r.row,
        bankDescription,
        ...(asRead ? { bankDate: asRead.date, bankAmount: asRead.amount } : {}),
        balanceAfter: r.balanceAfter,
        original,
        rate,
        valueDate,
        reference,
        sheetFingerprint: table?.sheetFingerprint ?? replaced?.sheetFingerprint ?? sheetFingerprint,
        operationKey,
        ...(conflict ? { edited } : {}),
        tableTransfer: r.tableTransfer === true,
        bankCategory: importedBankCategory(r.bankCategory ?? null),
        mcc: importedMcc(r.mcc ?? null),
        ...(fee !== null ? { bankFee: fee } : {}),
        ...(reversed
          ? { bankStatus: "failed" as const }
          : r.bankStatus === "processing"
            ? { bankStatus: "processing" as const }
            : {}),
      });
      // Written already by this batch (the unique key): never twice.
      if (!row) continue;
      created += 1;
      // IMP-04@main-flows AC12: the doubtful pairs of the new row, stored for the decision; written in this transaction.
      for (const link of (r.doubtful ?? []).slice(0, DOUBTFUL_PER_ROW)) {
        if (!DOUBT_REASONS.includes(link.reason) || link.with.toLowerCase() === row.id.toLowerCase())
          continue;
        await tx.insertDoubtful(householdId, {
          newId: row.id,
          otherId: link.with,
          accountId: account.accountId,
          reason: link.reason,
          batchId: input.batchId,
        });
      }
      if (manual) {
        // FR 5: «Злиття» — the manual one hidden, merged into the bank's row; its own event reversed first, so the
        // operation never counts twice (the hand-offs run in order). «Роз'єднати» gives it back.
        const after = await tx.update(householdId, {
          ...manual,
          hidden: true,
          mergedInto: row.id,
          version: manual.version + 1,
        });
        await handOff("merge", manual, after);
        await tx.publishImportMerged(householdId, {
          transactionId: row.id,
          duplicateId: manual.id,
          actorAccountId: input.actorId,
          mergeVersion: after.version,
        });
        merges.push({ transactionId: row.id, duplicateId: manual.id, mergeVersion: after.version });
      }
      if (ontoStatement && other) {
        // IMP-04@main-flows FR 6: the table's row is the hidden twin of the statement transaction, which stays and takes
        // its fingerprint, split, note and tags (its own values are kept); no event of the twin is ever posted. The
        // twin's category is carried by module categorization (`transactions.import-merged`).
        const twin = await tx.update(householdId, {
          ...row,
          hidden: true,
          mergedInto: other.id,
          version: row.version + 1,
        });
        await handOff("create", null, twin);
        const stays = await tx.update(householdId, {
          ...other,
          sheetFingerprint: r.sheetFingerprint!,
          split: other.split ?? row.split,
          note: other.note ?? row.note,
          tagIds: [...new Set([...other.tagIds, ...row.tagIds])],
          oneOff: other.oneOff || row.oneOff,
          version: other.version + 1,
        });
        await handOff("update", other, stays);
        await tx.publishImportMerged(householdId, {
          transactionId: other.id,
          duplicateId: row.id,
          actorAccountId: input.actorId,
          mergeVersion: twin.version,
        });
        merges.push({ transactionId: other.id, duplicateId: row.id, mergeVersion: twin.version });
        continue;
      }
      // IMP-01 FR 16: a posted «в обробці» one has its journal event — it is merged (its event reversed) before the row's
      // own event, so the operation never counts twice; reversed by a «Невдала» row, its amount leaves the balance. A
      // «Очікує» one (IMP-01@engine FR 3) goes the same way when replaced, so the person's category goes on too.
      const posted =
        other !== null && !manual && (other.status === "posted" || processing !== null) ? other : null;
      if (posted) {
        const after = await tx.update(householdId, {
          ...posted,
          hidden: true,
          mergedInto: row.id,
          version: posted.version + 1,
          ...(moving.length > 0 ? { superseded: true } : {}),
        });
        await handOff("merge", posted, after);
        // NFR-05: the person's category of the replaced one goes on to the completed row (as a manual one's, FR 5).
        if (processing && moving.length === 0) {
          await tx.publishImportMerged(householdId, {
            transactionId: row.id,
            duplicateId: posted.id,
            actorAccountId: input.actorId,
            mergeVersion: after.version,
          });
          merges.push({ transactionId: row.id, duplicateId: posted.id, mergeVersion: after.version });
        }
      }
      if (reversed && released) {
        // IMP-01@engine FR 3: the bank's row stops counting, the person's own one counts again. The record points at it
        // as a superseded one (no live duplicate), so the rollback of this batch can merge the two again.
        const own = await tx.update(householdId, {
          ...released,
          hidden: false,
          mergedInto: null,
          version: released.version + 1,
        });
        await handOff("unmerge", released, own);
        row = await tx.update(householdId, {
          ...row,
          mergedInto: own.id,
          superseded: true,
          version: row.version + 1,
        });
      }
      // FIN-03@accounts FR 44: the records merged into the replaced one are now merged into the completed row, which so
      // stays «Об'єднано» with «Роз'єднати»; their category (and the replaced one's) goes on with them.
      for (const id of moving) {
        const duplicate = await tx.find(householdId, id);
        if (!duplicate || duplicate.mergedInto !== replaced!.id) continue;
        const after = await tx.update(householdId, {
          ...duplicate,
          ...movedCarried(duplicate, replaced!.id, row.id, { counterparty, description: bankDescription }),
          mergedInto: row.id,
          version: duplicate.version + 1,
        });
        await handOff("merge", duplicate, after);
        const carried = {
          transactionId: row.id,
          duplicateId: id,
          mergeVersion: after.version,
          supersededId: replaced!.id,
        };
        await tx.publishImportMerged(householdId, { ...carried, actorAccountId: input.actorId });
        merges.push(carried);
      }
      // The record of a reversal is never «Нова транзакція» (no category rules on it).
      if (!reversed) await tx.publishCreated(householdId, row.id, r.fileCategoryId);
      await handOff("create", null, row);
      if (other && !manual && !posted) {
        // FR 6: «замінено» — the pending one merged into the posted row (hidden, kept for the batch's rollback).
        const after = await tx.update(householdId, {
          ...other,
          hidden: true,
          mergedInto: row.id,
          version: other.version + 1,
          ...(moving.length > 0 ? { superseded: true } : {}),
        });
        await handOff("merge", other, after);
      }
    }
    progress?.(rows.length);
    return { unlinked, held: heldRows };
  };
  const counts = await plan({
    candidates: tx.candidates,
    create,
    creditCard: (accountId) => accounts.get(accountId.toLowerCase())?.kind === "credit-card",
  });
  // Step 5: the money lock only now; the accounts as they are under it.
  await tx.lockAccounts(householdId, accountIds);
  const locked = await readAccounts();
  for (const w of wallets.values()) {
    const subaccount = subaccountFor(locked.get(w.accountId)!, w.currency);
    if (subaccount === "currency_mismatch" || subaccount.subaccountId !== w.subaccountId)
      throw new ImportWriteRefused("account-changed", { accountId: w.accountId });
  }
  if (!input.restore) await tx.recordWrite(householdId, input.batchId, counts, input.actorId, deps.now());
  return { first: true, counts, created, handOffs, merges };
}

/**
 * IMP-16@PoC FR 7, AC3: rows a later batch skipped as duplicates of the transactions of a batch that is rolled back now
 * are written as the later batch's own transactions, so the operations do not vanish. The same write as the apply's
 * (the same checks, locks and hand-offs, `writeImport` with `restore`), into the batch written before, and the caller's
 * `plan` runs inside it like the apply's — the duplicate plan over the accounts' transactions as they are under the
 * lock, so a row another batch (an earlier restore, a new import since the rollback) already brought in is not
 * written twice. Each row once by its key (batch, file, row): a repeat adds nothing; a batch rolled back meanwhile
 * gets nothing (`written` false).
 */
export async function restoreImport(
  deps: ImportWriteDeps,
  tx: ImportWriteTx,
  householdId: string,
  input: Omit<ImportWriteInput, "attemptId" | "restore">,
  plan: (context: ImportPlanContext) => Promise<void>,
) {
  return writeImport(
    deps,
    tx,
    householdId,
    { ...input, attemptId: input.batchId, restore: true },
    async (context) => {
      await plan(context);
      return {};
    },
  );
}

/**
 * #654: gives up an attempt of applying a batch unless the batch is written (module import-sessions: a refused apply,
 * and the daily recovery of one stuck «in progress»). Under the import lock of the batch's accounts — so a write of the
 * batch in progress finishes first — the counts of the batch's write when there is one (the attempt is not given up:
 * the caller finishes it), else the attempt is recorded as given up and null comes back: no write of it can follow.
 */
export async function settleImport(
  deps: Pick<ImportWriteDeps, "now">,
  tx: Pick<ImportWriteTx, "lockImport" | "written" | "voidAttempt">,
  householdId: string,
  input: Pick<ImportWriteInput, "batchId" | "attemptId" | "accountIds">,
): Promise<ImportCounts | null> {
  const accountIds = [...new Set(input.accountIds.map((id) => id.toLowerCase()))].sort();
  await tx.lockImport(householdId, accountIds);
  const written = await tx.written(householdId, input.batchId);
  if (written) return written;
  await tx.voidAttempt(householdId, input.batchId, input.attemptId, deps.now());
  return null;
}
