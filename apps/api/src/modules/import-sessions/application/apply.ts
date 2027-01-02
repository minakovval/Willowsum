import { currencyInfo, Decimal, isCurrencyAcceptedOn, isCurrencyCode, Money } from "@willowsum/domain-kernel";
import { filesToReadAgain, READ_AGAIN } from "./read-again.ts";
import {
  duplicateKey,
  duplicateKeys,
  operationKey,
  fingerprintRows,
  outcomeCounts,
  PlanTooLargeError,
  ROW_OUTCOMES,
  type FilledBatch,
  type IncomingRow,
  type KnownTransaction,
  type PlanDeps,
  type PlanRequest,
  type RowOutcome,
} from "../../duplicate-matching/index.ts";
import { isTransferMark, type StatementEvent } from "../../file-parsers/index.ts";
import {
  ImportBusy,
  importedRate,
  importedText,
  importedBankCategory,
  importedMcc,
  importedValueDate,
  ImportWriteRefused,
  ImportWriteVoided,
  type ImportCounts,
  type ImportCreated,
  type ImportedRowInput,
  type ImportPlanContext,
  type ImportWriteInput,
  type ImportWriteResult,
} from "../../transactions/index.ts";
import { maskNumbers, type BatchState } from "../domain/index.ts";
import { maskText } from "./mask-text.ts";
import {
  checkedResult,
  type ApplicationResult,
  type FinishPlan,
  type SkippedRow,
  type SkippedTx,
  type StoredApplication,
} from "./applications.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type Batch,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";
import { walletsAdded, type AddedWalletsTx } from "./added-wallets.ts";
import {
  accountsToCreate,
  ApplyAccountRefused,
  type AccountToCreate,
  type CreatedAccountsTx,
} from "./created-accounts.ts";
import {
  ApplyCategoryRefused,
  categoriesToCreate,
  type CategoryToCreate,
  type CreatedCategoriesTx,
} from "./created-categories.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { formsOf, joinFiles, overtakenDefaults } from "./account-join.ts";
import { progressTracker, type ApplyProgress } from "./apply-progress.ts";
import { balanceCurrency, eventsInAccountCurrency, reviewUnderChoice } from "./account-currency.ts";
import { fileCategoryKey, fileCategoryLabel } from "./file-categories.ts";
import { typedOf } from "./typed-fields.ts";
import { filledOf } from "./fill-amount.ts";
import { fileCategoryChoices, type FileCategoryChoices } from "./file-category-choices.ts";
import type { Confirmed, Remembered } from "../../import-recipes/index.ts";
import type { FormatUse } from "./format-use.ts";
import { rememberable } from "./account-memory.ts";
import { parsePurpose, storedAnswers, type FileParse, type ParseTx, type SealedParse } from "./parse.ts";
import type { StatementBalance } from "./statements.ts";
import { recordOpeningsBefore, type OpeningBalancesTx } from "./rollback-cleanup.ts";
import {
  balancesToSet,
  setBalances,
  type BalanceCounts,
  type BalanceOutcome,
  type BalanceToSet,
} from "./opening-balances.ts";
import type { BalanceSnapshot, NewOpeningStep, OpeningStepTx } from "./opening-steps.ts";
import {
  ADD_CURRENCIES_MAX,
  balanceStates,
  readiness,
  SYSTEM_ANSWER_KINDS,
  type AccountBalanceState,
  type AccountBalanceStates,
  type FilePlan,
  type Decided,
  type FileReview,
  type ReadinessCode,
} from "./review.ts";

/**
 * «Застосувати» (IMP-01@PoC FR 11; IMP-04@PoC FR 7, AC9; wave 2, the apply step, part a; #637). Nothing is written to
 * the books before it; then, in three steps:
 *
 * A. In this module's transaction with the batch locked: a finished result — returned as it is (FR 7: nothing new). Else
 *    the batch must be «розібрано» or «потребує перегляду» with the same version as checked, ready (IMP-05 FR 11), each
 *    file with its account, parsed, its rows writable (`fileRows`: an amount with more decimals than the currency has,
 *    also on a row closed «as read» — #637 item 1), and with nothing a later part brings (`ApplyUnsupported`). The
 *    result is stored «in progress» and the batch is «застосовано»: no decision, parse, cancel or delete changes it.
 * B. Module transactions writes the rows of every file in one of its transactions under the import and money locks of
 *    the batch's accounts (transactions `ImportedTransactions`), planning each file (duplicate-matching `planImport`)
 *    after the one before it is written; once per batch and once per row by their own keys.
 * C. The result's counts in this module's transaction, and the audit entry (IMP-04 FR 10): the counts, the engine's
 *    versions and the recipes.
 *
 * Before B commits, what C records beside the counts is kept with the result «in progress» (`FinishPlan`): the
 * statements' balances, the balances for today, the system's answers and choices.
 *
 * While B runs, the rows handled are saved as «done of rows» on the result «in progress» (`apply-progress.ts`,
 * IMP-08@main-flows FR 13), each save in this module's own short transaction; C replaces it with the counts.
 *
 * A crash after A leaves the result «in progress» (the batch read says `applying`): the next apply goes on from B under
 * the same attempt (B writes nothing twice), and the daily recovery (`recoverStuckApplications`) settles one nobody
 * retried; both finish with the kept `FinishPlan`. B refused (`ApplyRowsRefused`, `PlanTooLargeError`, a closed account,
 * `ImportBusy`, `ApplyStopped` asked by `stopApply`) — the attempt is given up (module transactions `settle`, under the accounts' import lock: a
 * write of the same attempt by a request that joined it finishes first and is kept), then the batch goes back to its
 * state and the result is removed, nothing written; a write of the given-up attempt that comes later is refused there
 * (`ImportWriteVoided` → 409, try again; #654).
 */

/** The parts of the apply not built yet: refused with nothing written (the batch stays as it is). */
export const APPLY_UNSUPPORTED = [
  // IMP-05 FR 8: an order of day and month other than the engine's — the dates are read again.
  "date-order",
] as const;
export type ApplyUnsupportedReason = (typeof APPLY_UNSUPPORTED)[number];

export class ApplyUnsupported extends Error {
  readonly reason: ApplyUnsupportedReason;

  constructor(reason: ApplyUnsupportedReason) {
    super(`The apply does not take this yet: ${reason}`);
    this.name = "ApplyUnsupported";
    this.reason = reason;
  }
}

/** IMP-05 FR 11: the batch is not ready; the readiness route explains each code. */
export class ApplyNotReady extends Error {
  readonly codes: readonly (ReadinessCode | typeof READ_AGAIN)[];

  constructor(codes: readonly (ReadinessCode | typeof READ_AGAIN)[]) {
    super(`The batch is not ready: ${codes.join(", ")}`);
    this.name = "ApplyNotReady";
    this.codes = codes;
  }
}

export const ROW_ISSUES = ["unreadable", "currency", "too-precise", "fee", "account", "text"] as const;
export type RowIssue = (typeof ROW_ISSUES)[number];
/** What a row of the issue «unreadable» misses. */
export const ROW_UNREAD = ["no-date", "no-amount", "no-date-amount"] as const;
/**
 * What more an issue says (#703 round 1), a field of its own beside the closed `issue` codes: `fee-basis` — «fee», the
 * statement's balances do not tell whether the amount includes the fee (the fee itself reads).
 */
export const ROW_ISSUE_DETAILS = ["fee-basis", ...ROW_UNREAD] as const;
export type RowIssueDetail = (typeof ROW_ISSUE_DETAILS)[number];

/** At most this many rows are named in a refusal. */
export const ROWS_NAMED = 20;

/**
 * #654: the most rows one apply writes (all its files; a technical ceiling, the same for every plan, IMP-01 FR 13).
 * Past it — `ApplyTooLarge`, nothing written: the batch is split into several.
 */
export const APPLY_ROWS_MAX = 100_000;

export class ApplyTooLarge extends Error {
  constructor() {
    super("The batch has more rows than one apply writes");
    this.name = "ApplyTooLarge";
  }
}

/** #654: an apply «in progress» this long after it started is stuck (its request ended): the recovery settles it. */
export const STUCK_AFTER_MS = 15 * 60 * 1000;
/** At most this many stuck applies of a space are settled by one run of the recovery. */
export const STUCK_PER_RUN = 20;

/** Rows that cannot be written as they are; the person excludes or answers them. Nothing written. */
export class ApplyRowsRefused extends Error {
  readonly rows: readonly {
    readonly fileId: string;
    readonly row: number | null;
    readonly issue: RowIssue;
    readonly detail?: RowIssueDetail;
  }[];
  /** All the rows that cannot be written; `rows` names at most {@link ROWS_NAMED} of them. */
  readonly refusedRows: number;

  constructor(rows: ApplyRowsRefused["rows"]) {
    super(`Rows cannot be written: ${rows.length}`);
    this.name = "ApplyRowsRefused";
    this.refusedRows = rows.length;
    this.rows = rows.slice(0, ROWS_NAMED);
  }
}

/**
 * IMP-18@main-flows FR 3: a transaction recorded after the batch was last looked at (parsed, decided, or returned here
 * before) forms a doubtful pair with a row of the batch. Nothing is written; the pairs go back to «Перевірка» — the same
 * apply asked again, once the person has seen them, goes through (the refusal itself moves the batch's last action).
 */
export class ApplyPairsReturned extends Error {
  /** Per file: the rows that form a new doubtful pair; row numbers only. */
  readonly rows: readonly { readonly fileId: string; readonly row: number }[];

  constructor(rows: readonly { readonly fileId: string; readonly row: number }[]) {
    super(`New doubtful pairs: ${rows.length} rows`);
    this.name = "ApplyPairsReturned";
    this.rows = rows.slice(0, ROWS_NAMED);
  }
}

/** IMP-08@main-flows FR 13: the person stopped the write before it committed; nothing of the batch's rows is written. */
export class ApplyStopped extends Error {
  constructor() {
    super("The apply was stopped by the person");
    this.name = "ApplyStopped";
  }
}

/** The ports the apply adds to the batch's transaction. */
export interface ApplicationTx extends SkippedTx {
  application(batchId: string): Promise<StoredApplication | null>;
  startApplication(
    application: StoredApplication & { readonly fromState: "parsed" | "needs-review" },
  ): Promise<void>;
  /** How far the write is: only the attempt's own row «in progress», so a late save changes nothing. */
  saveProgress(batchId: string, attemptId: string, progress: ApplyProgress): Promise<boolean | void>;
  /** Marks the batch's apply «in progress» to stop; `not-writing` — there is none and nothing changed. */
  askStop(batchId: string): Promise<"asked" | "already" | "not-writing">;
  /** Whether this attempt was asked to stop. */
  stopAsked(batchId: string, attemptId: string): Promise<boolean>;
  /** A new request to apply goes on with an attempt: a stop asked before it does not count. */
  clearStop(batchId: string, attemptId: string): Promise<void>;
  /** IMP-17@engine: the rows of the running apply that the account's balance holds, kept for a retry. */
  saveInBalance(batchId: string, attemptId: string, rows: readonly string[]): Promise<void>;
  /** What the finish records, kept before the rows commit: only the attempt's own row «in progress». */
  saveFinish(batchId: string, attemptId: string, plan: FinishPlan): Promise<void>;
  /** Only the attempt's own row «in progress». */
  finishApplication(batchId: string, attemptId: string, result: ApplicationResult): Promise<void>;
  dropApplication(batchId: string, attemptId: string): Promise<void>;
  /** #654: the applies «in progress» that started before `before`, the oldest first. */
  stuckApplications(before: Date, limit: number): Promise<readonly StoredApplication[]>;
  /** FR 3: the applied batch with a file of the same content for the same account; null — none. */
  sameFileApplied(batchFileId: string, accountId: string): Promise<string | null>;
  /** IMP-05@main-flows FR 12 (#2545): the files of `ofBatchId` with the same content as this batch file. */
  sameFileIn(batchFileId: string, ofBatchId: string): Promise<readonly string[]>;
  /**
   * IMP-05@main-flows FR 12 (#2485): the space's other applied statement batches with a column chosen for empty amounts
   * (decision `fill-amount`), one entry for each currency chosen.
   */
  filledBefore(batchId: string): Promise<FilledBatch[]>;
}

export type ApplyBatchesTx = ReviewBatchesTx &
  ParseTx &
  ApplicationTx &
  CreatedAccountsTx &
  AddedWalletsTx &
  CreatedCategoriesTx &
  OpeningBalancesTx &
  OpeningStepTx & {
    /**
     * IMP-18@main-flows FR 3 (#1873): how many milliseconds the database clock (the one that stamps a transaction's
     * `created_at`) is ahead of the application clock reading `appNow`; negative when behind.
     */
    databaseClockAhead(appNow: Date): Promise<number>;
  };

export interface ApplyPorts {
  /** IMP-16@import FR 1: whether the caller may cancel the batch's import. Absent — they may. */
  readonly mayStop?: (batch: Batch) => boolean;
  /** ENG-08@engine FR 16: whether the space is on the new engine, one answer per request; absent — off. */
  readonly engineOn?: () => Promise<boolean>;
  /** IMP-01@engine FR 3: the space's new engine — a «в обробці» row does not move the balance. Absent — off. */
  readonly pendingOutsideBalance?: () => Promise<boolean>;
  /** This module's transaction bound to the caller's space. */
  readonly run: <T>(work: (tx: ApplyBatchesTx) => Promise<T>) => Promise<T>;
  /** Opens the parse's sealed rows (household `SpaceKeys.openBytes`). */
  readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
  /** Module transactions' `ImportedTransactions.write`. */
  readonly write: (
    input: ImportWriteInput,
    plan: (context: ImportPlanContext) => Promise<ImportCounts>,
  ) => Promise<ImportWriteResult>;
  /**
   * ENG-09@engine FR 1: account memory of the caller's space — told what was confirmed once the batch is written. A
   * failure never fails the apply: the next file's card only asks again. Absent — nothing is remembered.
   */
  readonly memory?: {
    /** Whether the space's files are read by the new engine; off — nothing is read or written. */
    enabled(): Promise<boolean>;
    remember(accountId: string, actorId: string, source: string, confirmed: Confirmed): Promise<Remembered>;
    /** ENG-09@engine FR 7: keeps which format a file of the batch confirmed, by the fields' names alone. */
    record(use: FormatUse): Promise<void>;
    failed(error: unknown): void;
  };
  /** A save of the progress failed; the apply goes on. */
  readonly progressFailed?: (error: unknown) => void;
  /** Module transactions' `ImportedTransactions.settle` (#654). */
  readonly settle: (
    input: Pick<ImportWriteInput, "batchId" | "attemptId" | "accountIds">,
  ) => Promise<ImportCounts | null>;
  /**
   * Module transfer-matching's `CardPaymentTransfers.ownSourceKeys` for the caller's space; absent — none. Called before
   * the write with the unmasked texts; a failure is swallowed — the lines are then only flagged for review.
   */
  readonly ownSources?: (
    lines: readonly {
      readonly rawText: string;
      readonly accountId: string;
      readonly date: string;
      readonly amount: Money;
    }[],
  ) => Promise<readonly string[]>;
  /**
   * BUD-14@PoC FR 19: the merchant of each description (module categorization's `ImportMerchants`, the history's rule)
   * for the caller's space; absent — none. Used only for a row without a counterparty.
   */
  readonly merchantsOf?: (
    descriptions: readonly (string | null)[],
    counterparties?: readonly (string | null)[],
  ) => Promise<(string | null)[]>;
  /**
   * IMP-08@main-flows FR 8 (G3): module accounts' `FileAccountCreation.create` for the caller's space — «Створити
   * рахунок». Absent — a batch with such a decision cannot be applied (the route answers 500).
   */
  readonly createAccount?: (
    input: Pick<
      AccountToCreate,
      "accountId" | "name" | "bank" | "currency" | "number" | "otherCurrencies"
    > & {
      /** The currencies whose balance the apply sets after the rows: not given until it is set. */
      readonly balancesToCome?: readonly string[];
    },
  ) => Promise<{ readonly kind: "created" | "exists" | "invalid" | "duplicate" }>;
  /**
   * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2): module accounts' `FileAccountCreation.setOpeningBalance`
   * for the caller's space, after the rows are written. Absent — no balance is set (the account shows «Вказати залишок»).
   */
  readonly setOpeningBalance?: (
    input: BalanceToSet,
    /** The account as the figure was made for: over anything else module accounts refuses it. */
    said?: { readonly day: string; readonly operations: string; readonly expected: readonly string[] },
  ) => Promise<BalanceOutcome>;
  /**
   * IMP-08@main-flows FR 8 (issue #2687): what is known of the account now, for a balance that could not be set — it is
   * then kept as a step and set by a job. Null — no such account. Absent — nothing is kept.
   */
  readonly balanceSnapshot?: (input: {
    readonly batchId: string;
    readonly accountId: string;
    readonly currency: string;
    /** When the apply started: what was entered after it is not part of the figure. */
    readonly asOf: Date;
  }) => Promise<BalanceSnapshot | null>;
  /**
   * IMP-16@main-flows FR 3, issue #1653 item 2: module accounts' `openingBalanceOf` for the caller's space — the figure an
   * account has now, kept with the batch before it is set so «Скасувати імпорт» can put it back. Absent — a balance is
   * set without the record (a wiring without the cancel's cleanup).
   */
  readonly openingBalanceOf?: (
    accountId: string,
    currency: string,
  ) => Promise<{ readonly kind: "read"; readonly amount: string | null } | { readonly kind: "not-found" }>;
  /**
   * IMP-17@engine: module accounts' `statementState` for the caller's space — what an account holds, before a file's
   * closing balance is set on it without a question. Absent — the file alone decides.
   */
  readonly statementState?: (accountId: string, currency: string) => Promise<AccountBalanceState | null>;
  /**
   * IMP-08@main-flows FR 9, FR 10 (G3 part 3): module categories' `FileCategoryCreation.create` for the caller's space —
   * «Створити категорію». Absent — a batch with such a decision cannot be applied (the route answers 500).
   */
  readonly createCategory?: (input: {
    readonly id: string;
    readonly name: string;
    readonly group: CategoryToCreate["group"];
  }) => Promise<{ readonly kind: "created" | "exists" | "invalid" | "duplicate" }>;
  /**
   * IMP-08@main-flows FR 9, FR 11 (G15 part 1): module categories' `FileCategoryCreation.match` for the caller's space — the
   * categories a label's name matches (a sure match takes the rows without a decision) and which of the mapped ids are
   * the space's. Absent — a batch with a «зіставити з наявною» decision cannot be applied (the route answers 500).
   */
  readonly matchCategories?: (
    labels: readonly string[],
    ids: readonly string[],
  ) => Promise<{
    readonly matches: readonly {
      readonly kind: "same" | "similar" | "none";
      readonly categoryId: string | null;
      /** The match is the space's «Переказ» (module categories `FileCategoryMatch.transfer`). */
      readonly transfer?: boolean;
    }[];
    readonly named: readonly { readonly id: string; readonly transfer?: boolean }[];
  }>;
  /**
   * IMP-16@main-flows FR 3 (#1782): module accounts' `walletCurrencies` for the caller's space — the currencies an
   * existing account has wallets for now, so the apply records the wallets its rows add before they are written. Absent
   * — none is recorded (a wiring without the cancel's cleanup).
   */
  readonly walletCurrencies?: (accountId: string) => Promise<readonly string[] | null>;
  /** Module duplicate-matching's `planImport` for the caller's space. */
  readonly plan: (deps: PlanDeps, request: PlanRequest) => Promise<readonly RowOutcome[]>;
}

/** A row as the apply writes it: the plan's input and the texts the transaction keeps. */
export interface ApplyRow extends IncomingRow {
  readonly counterparty: string | null;
  /** IMP-02 FR 4: the original amount and currency, signed as the row's amount; null — none or not a known currency. */
  readonly original: Money | null;
  /** IMP-02 FR 4: the bank's rate (module transactions' `importedRate`); null — none. */
  readonly rate: string | null;
  readonly valueDate: string | null;
  /** IMP-02 FR 4: the bank's reference, masked as the description is. */
  readonly reference: string | null;
  /** BUD-01 FR 4: the bank's own category (masked as the description is) and the merchant category code; null — none. */
  readonly bankCategory: string | null;
  readonly mcc: string | null;
  /**
   * BUD-01@main-flows FR 4 (G6 part 2): the key of the category the user's own column names for the row (`fileCategoryKey`);
   * absent — none. `fileCategoryId` — the category of the space it becomes (set by the apply from the batch's decisions).
   */
  readonly fileCategoryKey?: string;
  readonly fileCategoryId?: string;
  /**
   * BUD-12@main-flows FR 1, IMP-03@main-flows FR 1 (G6 part 3): the row is a row of the user's own table (the file has a
   * category, subcategory or transfer column), not of a bank statement; `tableTransfer` — its transfer column marks it
   * (`isTransferMark`, as the history review reads it). Absent — a statement row.
   */
  readonly fromTable?: true;
  readonly tableTransfer?: true;
  /**
   * IMP-18@main-flows FR 1 (#1761): the fingerprint of the row of the user's own table (the file card says «table»), kept
   * with the transaction apart from the bank's values; absent — a statement row (`sheetFingerprintsOf`).
   */
  readonly sheetFingerprint?: string;
  /** IMP-02 FR 5: the bank's fee in `amount` (the fee charged, positive); null — none. */
  readonly fee: Money | null;
  /** IMP-05@main-flows FR 9: the fields of a typed row the person changed (`asRead` holds the read values). */
  readonly typedFields?: readonly ("date" | "amount" | "description" | "counterparty")[];
}

/**
 * IMP-02 FR 4: the original amount of a row in its own currency, signed as the amount written (a flipped row flips it
 * too); null — the row has none, its currency is not settled, or the books cannot hold it (it is no part of the money).
 */
function originalOf(e: StatementEvent, amount: Money): Money | null {
  const code = e.original?.currency ?? null;
  if (!e.original || code === null || !isCurrencyCode(code)) return null;
  try {
    const size = new Decimal(e.original.amount).abs();
    return Money.of(amount.isNegative() ? size.negated() : size, code);
  } catch {
    return null;
  }
}

/**
 * BUD-12@main-flows FR 1 (G6 part 3): a row of the user's own table — the parse read its category, subcategory or
 * transfer cell (`StatementOptions.userCells`: present, also as null, only for such a file) — as against a bank statement
 * row, which has none of them.
 */
export function isTableRow(e: Pick<StatementEvent, "category" | "subcategory" | "transferMark">): boolean {
  return e.category !== undefined || e.subcategory !== undefined || e.transferMark !== undefined;
}

/** What a row moves on its account: the chosen reading, the flipped sign and a fee not in the amount. Throws on a text that is no number. */
export function movementOf(
  e: StatementEvent,
  read: string,
  flipped: boolean,
  chosen: string | undefined,
): Decimal {
  // IMP-05@main-flows FR 8: a typed amount is what moves on the account — no reading, flip or fee is laid over it.
  if (typedOf(e)?.fields.amount !== undefined) return new Decimal(read);
  const engine = new Decimal(read);
  // IMP-05 FR 7: the chosen reading's value with the sign the engine read for the row.
  let amount = chosen === undefined ? engine : new Decimal(chosen).abs().times(engine.isNegative() ? -1 : 1);
  if (flipped) amount = amount.negated();
  // The account's movement: the amount with its fee in it (monobank), or the amount less the fee.
  if (e.fee && e.feeIncluded === false) amount = amount.minus(new Decimal(e.fee.amount).abs());
  return amount;
}

/**
 * The account's currency for a row whose own is not settled (IMP-02@main-flows FR 1); null — it must be asked: the parse
 * said so, or the one code the file names for the account is another one.
 */
export function lentCurrency(
  e: Pick<StatementEvent, "currencyAbsent" | "currencyNamed" | "currencyOneOf">,
  accountCurrency: string | null,
): string | null {
  if (e.currencyAbsent) return null;
  if (e.currencyOneOf && accountCurrency !== null && !e.currencyOneOf.includes(accountCurrency)) return null;
  return e.currencyNamed === undefined || e.currencyNamed === accountCurrency ? accountCurrency : null;
}

/**
 * The row's currency can be written into the account: a known code, accepted on the row's date (owner decision
 * 2026-12-04 («1а»): an HRK row only with a date before 2023-01-01), and never the operation's currency in an account of
 * another one. One rule for the apply, «Перевірка» and the preview of a currency choice.
 */
export function isCurrencyWritable(
  e: Pick<StatementEvent, "currencyOfOperation">,
  date: string,
  currency: string,
  accountCurrency: string | null,
): boolean {
  if (e.currencyOfOperation === true && accountCurrency !== null && currency !== accountCurrency)
    return false;
  return isCurrencyCode(currency) && isCurrencyAcceptedOn(currency, date);
}

/** The writable rows of one file under its plan, or the issues of the rows that are not. Pure. */
export function fileRows(
  events: readonly StatementEvent[],
  plan: FilePlan,
  review: Pick<FileReview, "accountCurrency" | "checks"> & { readonly accountId?: string | null },
): {
  readonly rows: readonly ApplyRow[];
  readonly excluded: number;
  readonly zero: number;
  /** IMP-01 FR 16 (owner, 2026-11-29): rows the bank marked «Невдала» — no transaction, counted apart. */
  readonly failed: number;
  /**
   * IMP-01 FR 16: those «Невдала» rows that read (date, amount, currency, text) — never written; the plan reverses the
   * «в обробці» transaction an earlier statement wrote for the same operation (duplicate-matching `PlanInput.failed`).
   */
  readonly failedRows: readonly IncomingRow[];
  /**
   * IMP-03 FR 15, AC15 (owner, 2026-11-30, item 8 (б)): the text of each incoming row (amount above zero) BEFORE the
   * IBAN is masked, by row — read in memory by the own-source check of the apply, never stored or logged.
   */
  readonly raw: ReadonlyMap<number, string>;
  readonly issues: readonly {
    readonly row: number;
    readonly issue: RowIssue;
    readonly detail?: RowIssueDetail;
  }[];
} {
  const raw = new Map<number, string>();
  const excluded = new Set(plan.excluded);
  const flipped = new Set(plan.flipped);
  // IMP-05@main-flows FR 12 (#2485): «імпортувати все одно» is the person's consent to write a filled row.
  const forced = new Set(plan.forced);
  const readings = new Map(plan.readings.map((r) => [r.row, r.value]));
  // IMP-15 FR 3: of a file with several accounts, only the rows of the accounts of this part (a row in no account — an
  // empty account column — and the rows of a skipped account are left out, counted as excluded).
  const own = plan.accounts ? new Set(plan.accounts.map((a) => a.key)) : null;
  // The parts of one file add their `excluded` up: a row of another part's account is that part's to count, a row no part
  // takes (a skipped account, no account) is counted by the leading part alone.
  const elsewhere = new Set(plan.elsewhere ?? []);
  const rows: ApplyRow[] = [];
  const issues: { row: number; issue: RowIssue; detail?: RowIssueDetail }[] = [];
  let zero = 0;
  let skipped = 0;
  let failed = 0;
  const failedRows: IncomingRow[] = [];
  for (const e of events) {
    if (own && !own.has(e.account ?? "")) {
      if (plan.leader !== false && !elsewhere.has(e.account ?? "")) skipped += 1;
      continue;
    }
    if (excluded.has(e.row)) {
      skipped += 1;
      continue;
    }
    // IMP-01 FR 16: a row the bank marked «Невдала» creates no transaction — and is no refusal, whatever it holds. Read
    // as far as it goes (amount as written for a row: the sign flipped, a fee not in it taken off), for the plan only.
    if (e.bankStatus === "failed") {
      failed += 1;
      // A reversal is the bank's fact: the plan compares the row as read, never the typed values.
      const read = failedRow(typedOf(e)?.read ?? e, flipped.has(e.row), review.accountCurrency);
      if (read !== null) failedRows.push(read);
      continue;
    }
    const leg = e.legs.length === 1 ? e.legs[0]! : null;
    // A row whose currency must not be assumed stays without one: the person sees it (`currency`).
    const currency = leg?.currency ?? e.currency ?? lentCurrency(e, review.accountCurrency);
    if (!leg || e.date === null) {
      const detail = leg ? "no-date" : e.date === null ? "no-date-amount" : "no-amount";
      issues.push({ row: e.row, issue: "unreadable", detail });
      continue;
    }
    if (currency === null || !isCurrencyWritable(e, e.date, currency, review.accountCurrency)) {
      issues.push({ row: e.row, issue: "currency" });
      continue;
    }
    // IMP-02 FR 5 (#698): a fee is written as the event's own leg, never dropped. Refused only when its cell does not
    // read, or the parse did not tell whether the amount includes it (a parse sealed before that was read).
    if (e.flags.includes("fee-unreadable")) {
      issues.push({ row: e.row, issue: "fee" });
      continue;
    }
    // #703: the statement's balances do not tell whether the amount includes the fee — shown, never guessed.
    if (e.flags.includes("fee-basis-unknown")) {
      issues.push({ row: e.row, issue: "fee", detail: "fee-basis" });
      continue;
    }
    const feeCharged = e.fee && !new Decimal(e.fee.amount).isZero() ? new Decimal(e.fee.amount).abs() : null;
    if (feeCharged !== null && (e.feeIncluded === undefined || (e.fee!.currency ?? currency) !== currency)) {
      issues.push({ row: e.row, issue: "fee" });
      continue;
    }
    let amount: Decimal;
    try {
      amount = movementOf(e, leg.amount, flipped.has(e.row), readings.get(e.row));
    } catch {
      issues.push({ row: e.row, issue: "unreadable" });
      continue;
    }
    // #637 item 1: a row closed «as read» (accept, «імпортувати все одно») keeps the engine's amount — never more
    // decimals than the currency has (a reading is checked when chosen; this checks every row).
    if (amount.decimalPlaces() > currencyInfo(currency).minorUnits) {
      issues.push({ row: e.row, issue: "too-precise" });
      continue;
    }
    if (amount.isZero()) {
      // IMP-05@main-flows FR 8: a typed fee that takes the whole amount never drops the row unnoticed.
      if (typedOf(e)?.fields.fee !== undefined) issues.push({ row: e.row, issue: "fee" });
      else zero += 1;
      continue;
    }
    let balance: Money | null;
    try {
      balance = e.balance === null ? null : Money.of(e.balance, currency);
    } catch {
      // A printed balance that does not read is not kept (it is no part of the money written).
      balance = null;
    }
    // An amount past what the books hold (20 integer digits) is the row's refusal, never a server error.
    let money: Money;
    let fee: Money | null;
    try {
      money = Money.of(amount, currency);
      fee = feeCharged === null ? null : Money.of(feeCharged, currency);
    } catch {
      issues.push({ row: e.row, issue: "unreadable" });
      continue;
    }
    // A fee the books cannot hold apart (more decimals than the currency, or all of the amount) is the row's refusal.
    if (
      fee !== null &&
      (feeCharged!.decimalPlaces() > currencyInfo(currency).minorUnits || money.plus(fee).isZero())
    ) {
      issues.push({ row: e.row, issue: "fee" });
      continue;
    }
    // IMP-05 business rule: an IBAN or a card number in the bank's text keeps its last 4 characters, in the books too.
    // #654: the text as the transaction keeps it (clipped to its column), so the plan compares what is stored.
    const description = importedText(maskText(e.description), "description");
    const counterparty = importedText(maskText(e.counterparty), "counterparty");
    const reference = importedText(maskText(e.reference), "reference");
    // #696 (IMP-04 FR 1): the key of a statement imported before the joined text — masked and clipped the same way; a
    // text the rule refuses is no key (the row is checked by its description).
    const typed = typedOf(e);
    const legacy = importedText(maskText((typed?.read ?? e).legacyDescription ?? null), "description");
    if (description === undefined || counterparty === undefined || reference === undefined) {
      issues.push({ row: e.row, issue: "text" });
      continue;
    }
    // IMP-05@main-flows FR 9: the bank's own text names the source; a text typed over it (masked) must not hide it.
    const printed = typed?.read ?? e;
    if (!money.isNegative()) raw.set(e.row, `${printed.counterparty ?? ""} ${printed.description ?? ""}`);
    const operation = operationKey(e.operationId);
    rows.push({
      row: e.row,
      ...(operation === null ? {} : { operationKey: operation }),
      date: e.date,
      amount: money,
      description,
      counterparty,
      balance,
      // IMP-01 FR 16: a row the bank marks «в обробці» keeps that origin, so the completed row of a later statement
      // replaces it and a «Невдала» one reverses it. The duplicate plan reads it as posted either way; whether it is
      // written outside the balance (IMP-01@engine FR 3) is decided at the write (`importedRowInput`).
      status: "posted",
      ...(e.bankStatus === "processing" ? { bankStatus: "processing" as const } : {}),
      // IMP-05@main-flows FR 12 (#2485): a typed amount or currency is the person's own, not the column's.
      ...(filledOf(e) !== undefined &&
      typed?.fields.amount === undefined &&
      typed?.fields.currency === undefined
        ? forced.has(e.row)
          ? { consented: true as const }
          : { filled: true as const }
        : {}),
      ...(legacy !== undefined && legacy !== null && legacy !== description
        ? { legacyDescription: legacy }
        : {}),
      ...oldMaskKeys(printed, description),
      ...(typed
        ? typedSides(e, typed, money, flipped.has(e.row), readings.get(e.row), review.accountCurrency)
        : {}),
      fee,
      original: originalOf(e, money),
      rate: importedRate(e.rate),
      valueDate: importedValueDate(e.valueDate),
      reference,
      // A control or format character becomes a space before the mask, so the groups of a number it separates are
      // masked as one number.
      bankCategory: importedBankCategory(maskText(e.bankCategory?.replace(/[\p{Cc}\p{Cf}]/gu, " ") ?? null)),
      mcc: importedMcc(e.mcc ?? null),
      ...(fileCategoryKey(e) === null ? {} : { fileCategoryKey: fileCategoryKey(e)! }),
      ...(isTableRow(e) ? { fromTable: true as const } : {}),
      ...(e.transferMark != null && isTransferMark(e.transferMark, true)
        ? { tableTransfer: true as const }
        : {}),
    });
  }
  return {
    rows: withSheetFingerprints(rows, events, review),
    excluded: skipped,
    zero,
    failed,
    failedRows,
    raw,
    issues,
  };
}

/**
 * IMP-04 FR 1: the texts an earlier import stored for the row (`maskNumbers` alone), where they differ from what is
 * stored now — further duplicate keys of the plan, never written. `read` — the row as the bank gave it.
 */
function oldMaskKeys(
  read: Pick<StatementEvent, "description" | "legacyDescription">,
  description: string | null,
): Pick<IncomingRow, "oldMaskDescription" | "oldMaskLegacyDescription"> {
  const old = (text: string | null | undefined) =>
    importedText(maskNumbers(text ?? null), "description") ?? undefined;
  const own = old(read.description);
  const legacy = old(read.legacyDescription);
  const now = importedText(maskText(read.description), "description");
  return {
    ...(own !== undefined && own !== now ? { oldMaskDescription: own } : {}),
    ...(legacy !== undefined && legacy !== description && legacy !== own
      ? { oldMaskLegacyDescription: legacy }
      : {}),
  };
}

/**
 * IMP-05@main-flows FR 9: what a typed row carries beside its values — the row as the bank read it (`asRead`: the
 * duplicate rules compare it, so a repeated statement still finds the transaction) and the fields a person changed, as
 * the transaction marks them (`typedFields`). A value that was not read stays the typed one. Pure.
 */
function typedSides(
  e: StatementEvent,
  typed: NonNullable<ReturnType<typeof typedOf>>,
  money: Money,
  flipped: boolean,
  chosen: string | undefined,
  accountCurrency: string | null,
): Pick<ApplyRow, "asRead" | "typedFields"> {
  const { read, fields } = typed;
  const leg = read.legs.length === 1 ? read.legs[0]! : null;
  const currency = leg?.currency ?? read.currency ?? lentCurrency(read, accountCurrency) ?? money.currency;
  let amount = money;
  if (leg && isCurrencyCode(currency))
    try {
      const moved = movementOf(read, leg.amount, flipped, chosen);
      if (!moved.isZero() && moved.decimalPlaces() <= currencyInfo(currency).minorUnits)
        amount = Money.of(moved, currency);
    } catch {
      // An amount that did not read is no key of its own: the typed one stands.
    }
  const changed: NonNullable<ApplyRow["typedFields"]>[number][] = [];
  if (fields.date !== undefined) changed.push("date");
  if (fields.amount !== undefined || fields.currency !== undefined || !amount.equals(money))
    changed.push("amount");
  if (fields.description !== undefined) changed.push("description");
  if (fields.counterparty !== undefined) changed.push("counterparty");
  return {
    asRead: {
      date: read.date ?? e.date!,
      amount,
      description: importedText(maskText(read.description), "description") ?? null,
    },
    typedFields: changed,
  };
}

/**
 * IMP-18@main-flows FR 1, IMP-04@main-flows FR 5 (#1761): the rows of the user's own table — the file card says «table»
 * (an account column, the user's categories, the wide format; IMP-01 FR 3) — carry the fingerprint of the row as the
 * table writes it: the account it goes to, date, amount, currency, text and category, and the occurrence among identical
 * rows of the file's part for that account (`fingerprintRows`). A statement imported later pairs with them by the merge,
 * never by the key of a statement row. A statement's rows, and a file with no account yet, have none. Pure.
 */
function withSheetFingerprints(
  rows: readonly ApplyRow[],
  events: readonly StatementEvent[],
  review: Pick<FileReview, "checks"> & { readonly accountId?: string | null },
): readonly ApplyRow[] {
  const accountId = review.accountId;
  if (review.checks.card?.kind !== "table" || accountId == null || rows.length === 0) return rows;
  const byRow = new Map(events.map((e) => [e.row, e]));
  const ordered = [...rows].sort((a, b) => a.row - b.row);
  const rowsWith = (textOf: (r: ApplyRow) => string | null) =>
    ordered.map((r) => {
      const e = byRow.get(r.row);
      // IMP-05@main-flows FR 9: the table's row is what the table says, not what was typed over it.
      const { date, amount } = r.asRead ?? r;
      const description = textOf(r);
      const cells = [e?.category, e?.subcategory].map((c) => (c ?? "").trim()).filter((c) => c !== "");
      return {
        accountId,
        date,
        amount,
        description,
        category: cells.length === 0 ? null : cells.join(" › "),
      };
    });
  const now = (r: ApplyRow) => (r.asRead ?? r).description;
  // The kept fingerprint is over the text as stored now: a hash of a whole number could be tried out against it.
  const prints = fingerprintRows(rowsWith(now));
  const before = fingerprintRows(rowsWith((r) => r.oldMaskDescription ?? now(r)));
  const printOf = new Map(ordered.map((r, i) => [r.row, i]));
  return rows.map((r) => {
    const i = printOf.get(r.row)!;
    const sheetFingerprint = prints[i]!;
    return {
      ...r,
      sheetFingerprint,
      ...(before[i] === sheetFingerprint ? {} : { oldSheetFingerprint: before[i]! }),
    };
  });
}

/**
 * IMP-01 FR 16: a «Невдала» row as the plan compares it with the «в обробці» one written before — the key's fields only
 * (date, amount, currency, the masked text), the amount read as for a written row; null — it does not read (it then
 * reverses nothing).
 */
function failedRow(e: StatementEvent, flip: boolean, accountCurrency: string | null): IncomingRow | null {
  const leg = e.legs.length === 1 ? e.legs[0]! : null;
  const currency = leg?.currency ?? e.currency ?? lentCurrency(e, accountCurrency);
  if (!leg || e.date === null || currency === null || !isCurrencyCode(currency)) return null;
  try {
    let amount = new Decimal(leg.amount);
    if (flip) amount = amount.negated();
    const fee = e.fee && !new Decimal(e.fee.amount).isZero() ? new Decimal(e.fee.amount).abs() : null;
    if (fee !== null && e.feeIncluded === false) amount = amount.minus(fee);
    if (amount.isZero()) return null;
    const description = importedText(maskText(e.description), "description");
    if (description === undefined) return null;
    const operation = operationKey(e.operationId);
    return {
      row: e.row,
      ...(operation === null ? {} : { operationKey: operation }),
      date: e.date,
      amount: Money.of(amount, currency),
      description,
      ...oldMaskKeys({ description: e.description }, description),
      balance: null,
      status: "posted",
    };
  } catch {
    return null;
  }
}

/** A row as module transactions writes it, with no link to another transaction (the apply's, the restore's). */
export function importedRowInput(
  fileId: string,
  accountId: string,
  r: ApplyRow,
  /** IMP-01@engine FR 3: the new engine writes a «в обробці» row «Очікує», outside the account's balance. */
  pendingOutsideBalance = false,
): ImportedRowInput {
  return {
    fileId,
    row: r.row,
    accountId,
    amount: r.amount,
    date: r.date,
    description: r.description,
    counterparty: r.counterparty,
    balanceAfter: r.balance,
    original: r.original,
    rate: r.rate,
    valueDate: r.valueDate,
    reference: r.reference,
    ...(r.operationKey ? { operationKey: r.operationKey } : {}),
    bankCategory: r.bankCategory,
    mcc: r.mcc,
    ...(r.fee !== null ? { fee: r.fee } : {}),
    ...(r.asRead ? { asRead: r.asRead } : {}),
    ...(r.typedFields && r.typedFields.length > 0 ? { typedFields: r.typedFields } : {}),
    ...(r.fileCategoryId !== undefined ? { fileCategoryId: r.fileCategoryId } : {}),
    ...(r.fromTable ? { fromTable: true } : {}),
    ...(r.tableTransfer ? { tableTransfer: true } : {}),
    ...(r.sheetFingerprint !== undefined ? { sheetFingerprint: r.sheetFingerprint } : {}),
    // IMP-01 FR 16: the origin «в обробці» kept on the transaction.
    ...(r.bankStatus === "processing" ? { bankStatus: "processing" as const } : {}),
    ...(r.bankStatus === "processing" && pendingOutsideBalance ? { status: "pending" as const } : {}),
  };
}

/**
 * IMP-01 FR 16: the hidden record of a «Невдала» row and the reversal of the «в обробці» one it stands for. IMP-01@engine
 * FR 3, switch on: a manual one merged into that one is given back.
 */
export function revertInput(
  fileId: string,
  accountId: string,
  f: IncomingRow,
  reverts: { readonly transactionId: string; readonly amount: Money },
  pendingOutsideBalance: boolean,
): ImportedRowInput {
  return {
    fileId,
    row: f.row,
    accountId,
    amount: f.amount,
    date: f.date,
    description: f.description,
    counterparty: null,
    balanceAfter: null,
    reverts: { ...reverts, ...(pendingOutsideBalance ? { releaseManual: true } : {}) },
    ifUnlinked: "skip",
  };
}

/**
 * IMP-01@engine FR 3: the «Невдала» rows that reverse nothing now because another batch's row reversed their operation
 * (`records`, the plan's candidates that are records of a reversal), each with that record — once each. They are kept
 * like the rows skipped as duplicates: the rollback of that batch gives the operation back, and they reverse it then.
 */
export function revertedAlready(
  accountId: string,
  batchId: string,
  failed: readonly IncomingRow[],
  planned: readonly RowOutcome[],
  records: Iterable<KnownTransaction>,
): { readonly row: number; readonly of: string; readonly ofBatchId: string }[] {
  const reverting = new Set(planned.flatMap((o) => (o.kind === "revert" ? [o.row] : [])));
  // By the key, so the work is linear in rows + records (a file has up to `APPLY_ROWS_MAX` rows).
  const free = new Map<string, KnownTransaction[]>();
  for (const t of records) {
    if (t.importBatchId === null || t.importBatchId === batchId) continue;
    const key = duplicateKey(accountId, { ...t, amount: t.bankAmount ?? t.amount });
    const list = free.get(key);
    if (list) list.push(t);
    else free.set(key, [t]);
  }
  for (const list of free.values()) list.reverse();
  return failed.flatMap((f) => {
    if (reverting.has(f.row)) return [];
    const record = duplicateKeys(accountId, f)
      .map((key) => free.get(key))
      .find((list) => list !== undefined && list.length > 0)
      ?.pop();
    return record ? [{ row: f.row, of: record.transactionId, ofBatchId: record.importBatchId! }] : [];
  });
}

/** One file as the apply takes it. */
export interface ReadyFile {
  readonly review: FileReview & { readonly accountId: string };
  readonly plan: FilePlan;
  readonly parse: FileParse;
  readonly sameFileAppliedIn: string | null;
}

type ParsedOf = Pick<ReadyFile, "parse">;

interface Checked {
  readonly batch: Batch;
  readonly started: StoredApplication | null;
  readonly files: readonly ReadyFile[];
  /**
   * IMP-15 FR 3 (#1635 N2): the files of several accounts whose every account the person skipped — no part is written,
   * their rows are all counted as excluded.
   */
  readonly idle: readonly ParsedOf[];
  /** IMP-08@main-flows FR 8: the accounts this apply makes before it writes. */
  readonly creates: readonly AccountToCreate[];
  /** IMP-08@main-flows FR 9: the categories this apply makes before it writes. */
  readonly categories: readonly CategoryToCreate[];
  /** G15 part 1: «зіставити з наявною» and «Імпортувати без категорій». */
  readonly categoryChoices: FileCategoryChoices;
  /** G3 part 2: the balances for today the decisions give (accounts made and accounts picked). */
  readonly balances: readonly BalanceToSet[];
  /** IMP-02@main-flows FR 3, AC3 (G14 part 2): the currencies «+ додати ще валюту» adds to each existing account. */
  readonly addCurrencies: Readonly<Record<string, readonly string[]>>;
  /** IMP-17@engine: the files' plans, knowing what the accounts hold. */
  readonly knowing: (states: AccountBalanceStates) => readonly FilePlan[];
  /** The batch's decisions: the rows are read in their accounts' currencies under them. */
  readonly decisions: readonly Decided[];
}

/**
 * IMP-02@main-flows FR 3, AC3 (G14 part 2): the currencies each existing account takes from the batch as wallets, by the
 * person's decisions «Це мій наявний» with «+ додати ще валюту» (codes only, each once, sorted; an account decided twice
 * in different files takes the union). At most {@link ADD_CURRENCIES_MAX} per account, the alphabetical cut the step's row
 * shows (account-rows.ts), so apply adds no more than the person saw (#1806). Pure.
 */
export function currenciesToAdd(
  reviews: readonly Pick<FileReview, "batchFileId">[],
  decisions: readonly Decided[],
): Readonly<Record<string, readonly string[]>> {
  const files = new Set(reviews.map((r) => r.batchFileId));
  const by = new Map<string, Set<string>>();
  for (const { decision: d } of decisions) {
    if (d.kind !== "file-account" || d.action !== "existing" || !d.accountId || !files.has(d.fileId))
      continue;
    if (!d.addCurrencies || d.addCurrencies.length === 0) continue;
    const id = d.accountId.toLowerCase();
    const set = by.get(id) ?? new Set<string>();
    for (const c of d.addCurrencies) set.add(c);
    by.set(id, set);
  }
  return Object.fromEntries([...by].map(([id, set]) => [id, [...set].sort().slice(0, ADD_CURRENCIES_MAX)]));
}

/** Keys: an account the batch makes, by its id; an existing one a file with several goes to, by «file:account id». */
export type AccountCurrencies = ReadonlyMap<string, string | null>;

/**
 * IMP-08@main-flows FR 8: the currencies the batch's decisions give its accounts, for the rows that have none of their
 * own — an account it makes: the one it is made in; an existing account of a file with several (#2379): the one it had
 * when chosen; null — it holds several, or two choices of one file differ: never guessed. Pure.
 */
export function accountCurrencies(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): AccountCurrencies {
  const out = new Map<string, string | null>(
    accountsToCreate(reviews, decisions).map((c) => [c.accountId, c.currency]),
  );
  for (const { decision: d } of decisions) {
    if (d.kind !== "file-account" || d.action !== "existing" || d.heldCurrency === undefined) continue;
    const at = `${d.fileId}:${d.accountId!.toLowerCase()}`;
    out.set(at, out.has(at) && out.get(at) !== d.heldCurrency ? null : d.heldCurrency);
  }
  return out;
}

/** The currency the file's rows are read in for the account they go to; `fallback` — the decisions give it none. */
export function currencyFor(
  currencies: AccountCurrencies,
  fileId: string,
  accountId: string,
  fallback: string | null,
): string | null {
  const held = currencies.get(`${fileId}:${accountId.toLowerCase()}`);
  if (held !== undefined) return held;
  return currencies.get(accountId) ?? fallback;
}

/**
 * The account(s) one file goes to under the person's decisions, as the review and the plan of each part; the apply's and
 * the restore's (#2347). `currencies`: of `accountCurrencies`. Empty — every account of a file with
 * several is skipped; null — the file has no account. Pure.
 */
export function accountParts(
  review: FileReview,
  plan: FilePlan,
  currencies: AccountCurrencies,
): readonly Pick<ReadyFile, "review" | "plan">[] | null {
  const to = (accountId: string) => ({
    ...review,
    accountId,
    accountCurrency: currencyFor(currencies, review.batchFileId, accountId, review.accountCurrency),
  });
  const several = plan.accounts;
  if (several) {
    // IMP-15 FR 3, FR 4: a file with several accounts is applied as one part for each account it goes to (the rows
    // of a skipped account are left out); all parts are of this batch and of this one original.
    const targets = [...new Set(several.flatMap((a) => (a.accountId ? [a.accountId] : [])))];
    return targets.map((accountId, i) => ({
      review: to(accountId),
      plan: {
        ...plan,
        accounts: several.filter((a) => a.accountId === accountId),
        elsewhere: several.filter((a) => a.accountId !== null && a.accountId !== accountId).map((a) => a.key),
        leader: i === 0,
      },
    }));
  }
  if (review.accountId !== null) return [{ review: { ...review, accountId: review.accountId }, plan }];
  // IMP-08@main-flows FR 8: a file that had no account goes where the person decided.
  return plan.ownAccountId === undefined ? null : [{ review: to(plan.ownAccountId), plan }];
}

const DECIDING: ReadonlySet<BatchState> = new Set(["parsed", "needs-review"]);

/** Step A's checks in the transaction (the batch locked); nothing written. */
async function check(
  tx: ApplyBatchesTx,
  batchId: string,
  engineOn: (() => Promise<boolean>) | undefined,
): Promise<Checked | StoredApplication> {
  const batch = await tx.lockBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const stored = await tx.application(batchId);
  if (stored && !stored.inProgress) return stored;
  if (stored ? batch.state !== "applied" : !DECIDING.has(batch.state))
    throw new BatchStateErrorFor(batch.state);
  // ENG-08@engine FR 16: under the batch's lock; an apply already started is finished as it was accepted.
  if (!stored && (await filesToReadAgain(tx, batch, engineOn)).size > 0)
    throw new ApplyNotReady([READ_AGAIN]);
  const reviews = await tx.reviews(batchId);
  const failed = new Set(await tx.failedParses(batchId));
  const accepted = (await tx.files(batchId)).filter((f) => f.fileId !== null && !failed.has(f.id));
  // Every accepted file is checked (a refused parse has no checks and nothing to write).
  if (accepted.some((f) => !reviews.some((r) => r.batchFileId === f.id)))
    throw new BatchStateErrorFor(batch.state);
  const decisions = await tx.decisions(batchId);
  const read = await tx.parses(batchId, "all");
  // IMP-08@main-flows FR 21: an apply already started is finished as it was accepted — the question is asked before one only.
  const unanswered = stored
    ? undefined
    : overtakenDefaults(decisions, joinFiles(reviews, decisions, formsOf(read)));
  const r = readiness(reviews, decisions, unanswered, new Map(), balanceCurrency);
  if (!r.ready) throw new ApplyNotReady(r.refusals.map((x) => x.code));
  const creates = accountsToCreate(reviews, decisions);
  const currencies = accountCurrencies(reviews, decisions);
  const parses = new Map(read.map((p) => [p.batchFileId, p]));
  const files: ReadyFile[] = [];
  const idle: ParsedOf[] = [];
  for (const review of reviews) {
    const plan = r.files.find((p) => p.fileId === review.batchFileId)!;
    const parse = parses.get(review.batchFileId);
    const parts = accountParts(review, plan, currencies);
    // #637 item 1: a file without an account is never applied (readiness refuses it too).
    if (parts === null) throw new ApplyNotReady(["confirm-account"]);
    if (parse?.state !== "parsed" || !parse.rowsSealed) throw new BatchStateErrorFor(batch.state);
    if (parts.length === 0) idle.push({ parse });
    for (const part of parts)
      files.push({
        ...part,
        parse,
        sameFileAppliedIn: await tx.sameFileApplied(review.batchFileId, part.review.accountId),
      });
  }
  return {
    batch,
    started: stored,
    knowing: (states: AccountBalanceStates) =>
      readiness(reviews, decisions, unanswered, states, balanceCurrency).files,
    files,
    idle,
    creates,
    categories: categoriesToCreate(reviews, decisions),
    categoryChoices: fileCategoryChoices(reviews, decisions),
    balances: balancesToSet(reviews, decisions),
    addCurrencies: currenciesToAdd(reviews, decisions),
    decisions,
  };
}

/**
 * The batch's balances for today (G3 part 2), each account's figure now kept with the batch first (issue #1653 item 2),
 * then handed to module accounts. Idempotent: a retried apply, a joined one and the recovery set the same figure again
 * (the earlier value recorded stays the first one). A figure whose earlier value could not be kept is not set.
 * `left` — the figures not set yet because the journal has not taken the rows (or not tried): the finish keeps them.
 */
export async function setBatchBalances(
  deps: Pick<Deps, "now">,
  ports: Pick<ApplyPorts, "run" | "setOpeningBalance" | "openingBalanceOf">,
  batchId: string,
  balances: readonly BalanceToSet[],
  /** Told the figures not set yet because the journal has not taken the rows (or not tried): the finish keeps them. */
  leaving?: (left: readonly BalanceToSet[]) => void,
): Promise<BalanceCounts> {
  const apply = ports.setOpeningBalance;
  if (!apply || balances.length === 0) return {};
  const done = new Set<string>();
  const set: typeof apply = async (b) => {
    const outcome = await apply(b);
    // A final answer, set or refused: nothing to try again.
    if (outcome.kind !== "postings-pending") done.add(`${b.accountId}:${b.currency}`);
    return outcome;
  };
  const report = () => leaving?.(balances.filter((b) => !done.has(`${b.accountId}:${b.currency}`)));
  const read = ports.openingBalanceOf;
  if (!read) {
    const counts = await setBalances(balances, set);
    report();
    return counts;
  }
  const { ready, skipped } = await recordOpeningsBefore(
    read,
    (rows) => ports.run((tx) => tx.recordOpeningsBefore(batchId, rows, deps.now())),
    balances,
  );
  const counts = await setBalances(ready, set);
  // The figure each account has now, the batch's, kept as well: the cancel puts the earlier one back only over it. A
  // failure leaves the row without it (the cancel then puts the earlier figure back as before).
  for (const b of ready) {
    try {
      const now = await read(b.accountId, b.currency);
      if (now.kind === "read")
        await ports.run((tx) =>
          tx.recordOpeningsAfter(
            batchId,
            [{ accountId: b.accountId, currency: b.currency, after: now.amount }],
            deps.now(),
          ),
        );
    } catch {
      // Left unrecorded.
    }
  }
  report();
  return skipped > 0
    ? { ...counts, "balances-pending": (counts["balances-pending"] ?? 0) + skipped }
    : counts;
}

/**
 * IMP-17@engine FR 6: the balance the server took from a file for an account the batch made is set, now or by a step,
 * only while the account holds the batch's rows alone: dates do not tell a person's operation from a «в обробці» row of
 * the file, and the account may be there before the rows (a stopped apply leaves it). `later` — an apply finished later:
 * only while nobody has said its balance either; the figure an earlier try set stands. A typed balance is set as before.
 */
function overBatchAlone(
  ports: Pick<ApplyPorts, "setOpeningBalance" | "openingBalanceOf" | "balanceSnapshot">,
  batchId: string,
  plan: FinishPlan,
  later: boolean,
): Pick<ApplyPorts, "setOpeningBalance" | "balanceSnapshot"> {
  const { setOpeningBalance: set, openingBalanceOf: read, balanceSnapshot: snapshot } = ports;
  if (!set || !read || !snapshot) return set ? { setOpeningBalance: set } : {};
  const files = new Set(plan.given);
  const keyOf = (b: { accountId: string; currency: string }) => `${b.accountId.toLowerCase()}:${b.currency}`;
  const given = new Set(plan.statements.flatMap((s) => (files.has(s.batchFileId) ? [keyOf(s)] : [])));
  const alone = async ({ accountId, currency }: { accountId: string; currency: string }) => {
    // As of the beginning of time: the batch's own operations only. Read before the balance, so one said since differs.
    const now = await snapshot({ batchId, accountId, currency, asOf: new Date(0) });
    const was = await read(accountId, currency);
    return now && was.kind === "read"
      ? { now, said: later && (was.amount !== null || now.said === true) }
      : null;
  };
  return {
    setOpeningBalance: async (b) => {
      if (!given.has(keyOf(b))) return set(b);
      const found = await alone(b);
      if (!found) return { kind: "not-found" };
      const { now, said } = found;
      return set(b, { day: now.day, operations: now.operations, expected: said ? [] : [now.state] });
    },
    balanceSnapshot: async (input) => {
      if (!given.has(keyOf(input))) return snapshot(input);
      const found = await alone(input);
      return found && !found.said ? found.now : null;
    },
  };
}

/** The figures a finish keeps: those the apply gave, and the steps for the ones it could not set (issue #2687). */
export interface GivenBalances {
  readonly saidAt: Date;
  readonly given: readonly BalanceToSet[];
  readonly steps: readonly NewOpeningStep[];
}

/** What is known of each account whose figure is left, read now, before the finish. */
async function givenBalances(
  ports: Pick<ApplyPorts, "balanceSnapshot">,
  batchId: string,
  actorId: string,
  saidAt: Date,
  given: readonly BalanceToSet[],
  left: readonly BalanceToSet[],
): Promise<GivenBalances | undefined> {
  const read = ports.balanceSnapshot;
  if (!read || given.length === 0) return undefined;
  const steps: NewOpeningStep[] = [];
  for (const b of left) {
    const { accountId, currency } = b;
    // A failure to read leaves the step refused, not lost.
    const snapshot = await read({ batchId, accountId, currency, asOf: saidAt }).catch(() => null);
    steps.push({ ...b, batchId, actorId, saidAt, snapshot });
  }
  return { saidAt, given, steps };
}

export interface Applied {
  readonly application: StoredApplication;
  /** False — the stored result of an earlier apply (FR 7): nothing was written now. */
  readonly first: boolean;
  /**
   * IMP-03 FR 15, AC15: of this apply's lines, the keys (module transfer-matching's `lineKey`) of the card payments whose
   * original text named a full own number; for the pairing after the commit (FR 16). Absent — none known.
   */
  readonly ownSources?: readonly string[];
}

const COUNTED: ReadonlySet<string> = new Set(ROW_OUTCOMES);

/** B's refusals: nothing was written by this attempt (module transactions rolled back). */
const refusedWrite = (error: unknown) =>
  error instanceof ApplyUnsupported ||
  error instanceof ApplyRowsRefused ||
  error instanceof ApplyPairsReturned ||
  error instanceof ApplyStopped ||
  error instanceof PlanTooLargeError ||
  error instanceof ImportWriteRefused ||
  error instanceof ImportBusy;

type Deps = BatchesDeps & { readonly engineVersion?: string };

/**
 * #654: gives the attempt up. Module transactions first (under the accounts' import lock): written meanwhile by a request
 * that joined it — its counts, the caller finishes the apply; else no write of the attempt can follow, and the batch
 * goes back to its state with the result removed (only this attempt's row «in progress»). Undefined — module
 * transactions could not answer (a lock wait, a failure): the result stays «in progress» for a retry or the recovery.
 */
async function giveUp(
  deps: Deps,
  ports: Pick<ApplyPorts, "run" | "settle">,
  batchId: string,
  attemptId: string,
  accountIds: readonly string[],
): Promise<ImportCounts | null | undefined> {
  let settled: ImportCounts | null;
  try {
    settled = await ports.settle({ batchId, attemptId, accountIds });
  } catch {
    return undefined;
  }
  if (settled) return settled;
  await ports.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    const stored = await tx.application(batchId);
    if (!batch || !stored?.inProgress || stored.attemptId !== attemptId) return;
    await tx.dropApplication(batchId, attemptId);
    // IMP-16 FR 7: the rows this attempt's plan skipped were never written; the next attempt plans them again.
    await tx.dropSkipped(batchId);
    // A row without its state (stored before it was kept): the state that asks for a review again.
    await tx.updateBatch(batchId, stored.fromState ?? "needs-review", deps.now());
  });
  return null;
}

/**
 * IMP-05@main-flows FR 6: «reading:2,sign:1» — the answers the system gave in the batch's files (a file of several
 * accounts counts once), empty when a person answered everything.
 */
export function systemAnswers(plans: readonly FilePlan[]): string {
  const once = [...new Map(plans.map((p) => [p.fileId, p])).values()];
  return SYSTEM_ANSWER_KINDS.flatMap((kind) => {
    const n = once.reduce((sum, p) => sum + (p.system?.[kind] ?? 0), 0);
    return n > 0 ? [`${kind}:${n}`] : [];
  }).join(",");
}

/** C: the counts of the attempt, once; the audit entry (IMP-04 FR 10) by `actorId`. */
async function finish(
  deps: Deps,
  run: ApplyPorts["run"],
  batchId: string,
  attemptId: string,
  counts: ImportCounts,
  actorId: string,
  statements: readonly StatementBalance[],
  system: string = "",
  chosen: readonly { readonly fileId: string; readonly choice: "update" | "keep" }[] = [],
  balances?: GivenBalances,
): Promise<Handed<Applied>> {
  return run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    const stored = await tx.application(batchId);
    if (stored && !stored.inProgress) return { result: { application: stored, first: false }, handOffs: [] };
    // Another attempt's row (this one was given up meanwhile): nothing of this one to finish.
    if (!stored || stored.attemptId !== attemptId) throw new BatchStateErrorFor(batch.state);
    const result = checkedResult({ counts });
    await tx.finishApplication(batchId, attemptId, result);
    const application = (await tx.application(batchId))!;
    // The versions of the files written: each reviewed file's parse.
    const parses = new Map((await tx.parses(batchId)).map((p) => [p.batchFileId, p]));
    const written = (await tx.reviews(batchId)).flatMap((r) => {
      const p = parses.get(r.batchFileId);
      return p?.state === "parsed" ? [p] : [];
    });
    const engines = [...new Set(written.map((p) => p.engineVersion))].sort().join(",");
    const recipes = [...new Set(written.flatMap((p) => (p.usedRecipeId ? [p.usedRecipeId] : [])))].sort();
    const changes = [
      { field: "state", before: stored.fromState ?? null, after: "applied" },
      { field: "engine", before: null, after: engines.slice(0, 64) },
      ...recipes.map((id) => ({ field: "recipe", before: null, after: id })),
      // IMP-05@main-flows FR 6: what the system answered because no person did (counts by kind), kept in the history.
      ...(system === "" ? [] : [{ field: "answers.system", before: null, after: system.slice(0, 64) }]),
      ...Object.entries(result.counts)
        .filter(([name, n]) => n > 0 || COUNTED.has(name))
        // A field name has no hyphen: «already-imported» is «rows.alreadyImported».
        .map(([name, n]) => ({
          field: `rows.${name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase())}`,
          before: null,
          after: String(n),
        })),
    ];
    // An audit hand-off carries at most 4 changes (its job's schema): the apply is a few entries in a row.
    const handOffs: BatchHandOff[] = [];
    for (let i = 0; i < changes.length; i += 4) {
      const handOff: BatchHandOff = {
        entityId: batchId,
        actorAccountId: actorId,
        action: "update",
        changeId: deps.newId(),
        changes: changes.slice(i, i + 4),
      };
      await tx.enqueueHandOff(handOff);
      handOffs.push(handOff);
    }
    // IMP-17 FR 3, FR 4: the balance steps, once, in this transaction.
    if (statements.length > 0) await tx.recordStatements(batchId, actorId, statements);
    // Issue #2687: the balances left for a job, in this transaction; the apply's figures outrank earlier batches' steps.
    if (balances) {
      await tx.supersedeOpeningSteps(batchId, balances.saidAt, balances.given);
      if (balances.steps.length > 0) await tx.recordOpeningSteps(balances.steps);
    }
    // IMP-17@engine: what the server chose where nothing was asked stands in the history as a person's choice does.
    for (const { fileId, choice } of chosen)
      await tx.upsertDecision(batchId, {
        slot: `balance:${fileId}`,
        fileId,
        decision: { kind: "balance", fileId, choice },
        decidedBy: actorId,
        decidedAt: deps.now(),
      });
    return { result: { application, first: true }, handOffs };
  });
}

/**
 * BUD-14@PoC FR 19: a row without a counterparty — the file has no such column, or the row's cell is empty — takes it,
 * and so its merchant, from the description text, by the history's rule; a row that has one (the column, the recipe's own
 * extraction, typed by the person) is untouched. The description stays as the bank printed it (masked, IMP-05). The
 * duplicate key does not read the counterparty (IMP-04 FR 1). Nothing is logged.
 */
export async function withDescriptionMerchants<T extends { readonly rows: readonly ApplyRow[] }>(
  out: T,
  ports: Pick<ApplyPorts, "merchantsOf">,
): Promise<T> {
  if (!ports.merchantsOf) return out;
  if (out.rows.every((r) => r.counterparty !== null)) return out;
  // Every row, with its own counterparty: a general phrase of the bank is told by the recipients beside it (BUD-21 FR 9).
  const merchants = await ports.merchantsOf(
    out.rows.map((r) => r.description),
    out.rows.map((r) => r.counterparty),
  );
  return {
    ...out,
    rows: out.rows.map((r, i) => {
      if (r.counterparty !== null) return r;
      const counterparty = importedText(merchants[i] ?? null, "counterparty");
      return counterparty ? { ...r, counterparty } : r;
    }),
  };
}

/**
 * IMP-08@main-flows FR 13: asks the running write of a batch to stop. It only leaves a mark on the apply «in progress»:
 * the write reads it between rows and once before it commits, then gives the attempt up. No write running, or the write
 * committed already — nothing changes (`stopping: false`, or a mark the finished result drops).
 */
export async function stopApply(
  deps: Deps,
  run: ApplyPorts["run"],
  actorId: string,
  batchId: string,
): Promise<Handed<{ readonly stopping: boolean }>> {
  return run(async (tx) => {
    if (!(await tx.findBatch(batchId))) throw new BatchNotFoundError();
    const asked = await tx.askStop(batchId);
    const handOffs: BatchHandOff[] = [];
    if (asked === "asked") {
      const handOff: BatchHandOff = {
        entityId: batchId,
        actorAccountId: actorId,
        action: "update",
        changeId: deps.newId(),
        changes: [{ field: "apply.stop", before: null, after: "requested" }],
      };
      await tx.enqueueHandOff(handOff);
      handOffs.push(handOff);
    }
    return { result: { stopping: asked !== "not-writing" }, handOffs };
  });
}

export async function applyBatch(
  deps: Deps,
  ports: ApplyPorts,
  actorId: string,
  batchId: string,
): Promise<Handed<Applied>> {
  const found = await ports.run((tx) => check(tx, batchId, ports.engineOn));
  if (!("files" in found)) return { result: { application: found, first: false }, handOffs: [] };
  // A stop asked of an interrupted attempt before this request does not count; one asked from here on does. Who may not
  // stop the import does not undo another's stop either: the write may still be running.
  const interrupted = (ports.mayStop?.(found.batch) ?? true) ? found.started?.attemptId : undefined;
  if (interrupted !== undefined) await ports.run((tx) => tx.clearStop(batchId, interrupted));
  const checked = await withAccountStates(found, ports.statementState);
  const clockAhead = await ports.run((tx) => tx.databaseClockAhead(deps.now()));

  // The rows of each file, opened from the parse's seal (never stored in the clear).
  const prepared: {
    file: ReadyFile;
    rows: readonly ApplyRow[];
    raw: ReadonlyMap<number, string>;
    excluded: number;
    zero: number;
    failed: number;
    failedRows: readonly IncomingRow[];
    /** The amount of each «в обробці» row the file prints, by its row. */
    pending: ReadonlyMap<number, string>;
  }[] = [];
  const issues: ApplyRowsRefused["rows"][number][] = [];
  // ENG-09@engine FR 1: what memory is told is made before the write, from what is already at hand; told after it.
  const enabled = await ports.memory?.enabled().catch((error) => {
    ports.memory!.failed(error);
    return false;
  });
  const memory = enabled ? ports.memory : undefined;
  const remembering: { accountId: string; fileId: string; source: string; confirmed: Confirmed }[] = [];
  let total = 0;
  // IMP-15 FR 3: the rows of a file with every account skipped are left out as a whole.
  let idleExcluded = 0;
  for (const { parse } of checked.idle) {
    const plain = await ports.open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed!);
    idleExcluded += (JSON.parse(new TextDecoder().decode(plain)) as SealedParse).events.events.length;
  }
  for (const file of checked.files) {
    const plain = await ports.open(
      parsePurpose(file.parse.batchFileId, file.parse.parseId),
      file.parse.rowsSealed!,
    );
    const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
    const engineOrder = sealed.analysis.dates?.chosen.value.order ?? null;
    if (file.plan.dateOrder !== null && file.plan.dateOrder !== engineOrder)
      throw new ApplyUnsupported("date-order");
    const events = eventsInAccountCurrency(
      sealed.events.events,
      file.review,
      checked.decisions,
      sealed.analysis,
    );
    const merged = await withDescriptionMerchants(
      fileRows(events, file.plan, reviewUnderChoice(file.review, checked.decisions)),
      ports,
    );
    for (const i of merged.issues) issues.push({ fileId: file.review.batchFileId, ...i });
    // BUD-01@main-flows FR 4 (G6 part 2): a row whose label the person decided «Створити категорію» takes that category
    // with the source «з файлу»; G15 part 1: «зіставити з наявною» takes the space's category, a label whose name the
    // space has without a decision takes it too (a sure match, IMP-08 FR 9), «Імпортувати без категорій» takes none; a
    // label «Пропустити» or a similar name without a decision leaves the row without one.
    const fileId = file.review.batchFileId;
    const out = await withFileCategories(
      ports,
      fileId,
      merged,
      events,
      checked.categories,
      checked.categoryChoices,
    );
    total += out.rows.length;
    // #654: one apply writes at most APPLY_ROWS_MAX rows (checked before anything is stored).
    if (total > APPLY_ROWS_MAX) throw new ApplyTooLarge();
    if (memory && sealed.engine) {
      try {
        const answers = await ports.run((tx) =>
          storedAnswers(tx, { open: (_, purpose, kept) => ports.open(purpose, kept) }, "", fileId),
        );
        const rows = new Set(out.rows.map((r) => r.row));
        const { accountId } = file.review;
        for (const told of rememberable(sealed.engine, answers, rows, fileId))
          remembering.push({ accountId, fileId, ...told });
      } catch (error) {
        memory.failed(error);
      }
    }
    prepared.push({
      file,
      rows: out.rows,
      raw: out.raw,
      excluded: out.excluded,
      zero: out.zero,
      failed: out.failed,
      failedRows: out.failedRows,
      pending: new Map(
        sealed.events.events.flatMap((e) =>
          e.bankStatus === "processing" && e.legs.length > 0 ? [[e.row, e.legs[0]!.amount] as const] : [],
        ),
      ),
    });
  }
  if (issues.length > 0) throw new ApplyRowsRefused(issues);

  // IMP-01@engine FR 3: read once, so the whole batch is written under one answer.
  const pendingOutsideBalance = (await ports.pendingOutsideBalance?.()) ?? false;

  // IMP-08@main-flows FR 8: «Створити рахунок» — the accounts are made now, before anything of the batch is written, so
  // a refusal leaves the batch as it was; recorded first (the batch's «створено цим пакетом»), made under the derived id.
  if (checked.creates.length > 0) {
    const printed = statementBalances(
      prepared.map((p) => p.file),
      checked.decisions,
    );
    const { statements, today } = pendingOutsideBalance
      ? { statements: printed, today: undefined }
      : withPendingPosted(printed, prepared);
    await makeAccounts(deps, ports, checked, withRowCurrencies(checked.creates, prepared), [
      ...checked.balances,
      ...autoBalances(checked, statements, today).balances,
    ]);
  }

  // IMP-08@main-flows FR 9, FR 10: «Створити категорію» — the same way, after the accounts and before the rows.
  if (checked.categories.length > 0) await makeCategories(deps, ports, batchId, checked.categories);

  // A: the result «in progress», the batch «застосовано» — unless a crashed apply left it so (its attempt goes on).
  const at = deps.now();
  const attemptId =
    checked.started?.attemptId ??
    (await ports.run(async (tx) => {
      const batch = await tx.lockBatch(batchId);
      if (!batch) throw new BatchNotFoundError();
      // Another apply of the batch started meanwhile: this one goes on with its attempt (step B writes nothing twice).
      const other = await tx.application(batchId);
      if (other?.inProgress) {
        // Only an apply of the same checks is joined: the one that started it moved the version by one from what it
        // checked. A decision in between (this request's checks are older) — try again, nothing written by it.
        if (batch.version !== checked.batch.version + 1) throw new BatchStateErrorFor(batch.state);
        return other.attemptId;
      }
      // A decision or a parse since the checks (the version moved), or a finished apply: try again.
      if (other || batch.version !== checked.batch.version) throw new BatchStateErrorFor(batch.state);
      const id = deps.newId();
      await tx.startApplication({
        batchId,
        result: { counts: {} },
        appliedBy: actorId,
        appliedAt: at,
        inProgress: true,
        fromState: batch.state as "parsed" | "needs-review",
        attemptId: id,
      });
      await tx.updateBatch(batchId, "applied", at);
      return id;
    }));

  // B: module transactions writes every file's rows, each file planned after the one before it is written.
  const accountIds = [...new Set(prepared.map((p) => p.file.review.accountId))];
  const progress = progressTracker({
    rows: prepared.reduce((n, p) => n + p.rows.length + p.failedRows.length, 0),
    save: (value) => ports.run((tx) => tx.saveProgress(batchId, attemptId, value)),
    now: deps.now,
    ...(ports.progressFailed ? { failed: ports.progressFailed } : {}),
  });
  const inBalance = new Set<string>();
  // The switch off, by file: the transactions the account had already for «в обробці» rows.
  const pendingOf = new Map<string, string[]>();
  const stopCheck = () => {
    if (progress.stopped()) throw new ApplyStopped();
  };
  // What the finish records; set by the write's plan, so only when this request planned the rows.
  let finishing: FinishPlan | undefined;
  let counts: ImportCounts;
  try {
    counts = (
      await ports.write(
        {
          batchId,
          attemptId,
          actorId,
          accountIds,
          fileIds: [...new Set(prepared.map((p) => p.file.review.batchFileId))],
          ...(Object.keys(checked.addCurrencies).length > 0 ? { addCurrencies: checked.addCurrencies } : {}),
        },
        async (context) => {
          const outcomes: RowOutcome[] = [];
          // FR 6: the amount of each pending transaction as the plan read it — a replacement is made only while the
          // pending one still has it (module transactions checks it under the row's lock).
          const pendingAmounts = new Map<string, Money>();
          // IMP-17@engine: the transactions the plan read that are in the account's balance («Проведена»).
          const posted = new Set<string>();
          // IMP-16 FR 7: the import batch each transaction the plan read belongs to (a duplicate of a batch's row).
          const batchOf = new Map<string, string>();
          // IMP-18@main-flows FR 3: when each transaction the plan read was recorded.
          const createdOf = new Map<string, string>();
          // IMP-01@engine FR 3: the records of a reversal the plan read.
          const reversals = new Map<string, KnownTransaction>();
          const candidates: PlanDeps["candidates"] = {
            page: async (householdId, query) => {
              const page = await context.candidates.page(householdId, query);
              for (const t of page) {
                // IMP-01 FR 16: a «в обробці» one too (posted): replaced or reversed only while it still has it.
                if (t.status === "pending" || t.bankStatus === "processing")
                  pendingAmounts.set(t.transactionId, t.amount);
                if (t.status === "posted") posted.add(t.transactionId.toLowerCase());
                if (pendingOutsideBalance && t.bankStatus === "failed") reversals.set(t.transactionId, t);
                if (t.importBatchId !== null) batchOf.set(t.transactionId.toLowerCase(), t.importBatchId);
                if (t.createdAt !== undefined) createdOf.set(t.transactionId.toLowerCase(), t.createdAt);
              }
              return page;
            },
          };
          // Here, not before the write: only the request that writes (under the accounts' lock) reports.
          progress.start();
          for (const p of prepared) {
            stopCheck();
            const fileProgress = progress.file(p.rows.length + p.failedRows.length);
            const fileId = p.file.review.batchFileId;
            const accountId = p.file.review.accountId;
            // IMP-15: the parts of one file each replace only their own account's skipped rows.
            const only = p.file.plan.accounts ? accountId : undefined;
            // IMP-05@main-flows FR 12 (#2485): read only for a file with a filled row.
            const filledBefore = p.rows.some((r) => r.filled)
              ? await ports.run((tx) => tx.filledBefore(batchId))
              : [];
            const same = p.file.sameFileAppliedIn;
            // IMP-05@main-flows FR 12 (#2545): read only for a consented row of a file applied before.
            const sameFileIds =
              same !== null && p.rows.some((r) => r.consented)
                ? await ports.run((tx) => tx.sameFileIn(fileId, same))
                : [];
            const planOf = (sameFileAppliedIn: string | null) =>
              ports.plan(
                { candidates },
                {
                  batchId,
                  accountId,
                  rows: p.rows,
                  failed: p.failedRows,
                  sameFileAppliedIn,
                  sameFileIds,
                  // FR 4 (#655): a card's balance also matches by its size (either basis); any other account by value.
                  creditCard: context.creditCard(accountId),
                  filledBefore,
                },
              );
            let planned = await planOf(p.file.sameFileAppliedIn);
            // IMP-18@main-flows FR 3: a doubtful pair with a transaction recorded after the batch was last looked at
            // (a manual one, say) goes back to «Перевірка» before anything is written; the confident matches among
            // them were merged by the plan above. Rows of the batch's own earlier attempt are not «new».
            // `lastActionAt` is the application's clock, `createdAt` the database's: both go to the database clock.
            const seenAt = checked.batch.lastActionAt.getTime() + clockAhead;
            const fresh = planned.filter((o) =>
              (o.doubtful ?? []).some((d) => {
                const id = d.with.toLowerCase();
                const at = createdOf.get(id);
                return at !== undefined && Date.parse(at) > seenAt && batchOf.get(id) !== batchId;
              }),
            );
            if (fresh.length > 0) throw new ApplyPairsReturned(fresh.map((o) => ({ fileId, row: o.row })));
            const byRow = new Map(p.rows.map((r) => [r.row, r]));
            const failedByRow = new Map(p.failedRows.map((r) => [r.row, r]));
            // IMP-16 FR 7: the rows skipped as duplicates of another batch's transactions, kept (this module's own
            // transaction) before the write commits: a crash after it leaves them with the rows' apply, a refused write
            // gives them up with the attempt (`giveUp`).
            const skippedDuplicates = (planned: readonly RowOutcome[]): SkippedRow[] =>
              planned.flatMap((o): SkippedRow[] => {
                // The whole file was brought in by another applied batch: its rows are restored with the rollback of
                // that batch, like the rows skipped one by one (no transaction of the row's own to name).
                if (o.kind === "already-imported" && o.batchId !== batchId)
                  return [
                    {
                      batchFileId: fileId,
                      row: o.row,
                      accountId,
                      ofTransactionId: null,
                      ofBatchId: o.batchId,
                    },
                  ];
                const ofBatchId =
                  o.kind === "duplicate" && !o.merge ? batchOf.get(o.of.toLowerCase()) : undefined;
                return o.kind === "duplicate" && ofBatchId !== undefined && ofBatchId !== batchId
                  ? [{ batchFileId: fileId, row: o.row, accountId, ofTransactionId: o.of, ofBatchId }]
                  : [];
              });
            // IMP-01@engine FR 3: the «Невдала» rows too — of a file applied before, or already done by another batch.
            const skippedFailed = (planned: readonly RowOutcome[], sameIn: string | null): SkippedRow[] => {
              if (!pendingOutsideBalance) return [];
              const skip = (row: number, ofTransactionId: string | null, ofBatchId: string) => ({
                batchFileId: fileId,
                row,
                accountId,
                ofTransactionId,
                ofBatchId,
              });
              if (sameIn !== null)
                return sameIn === batchId ? [] : p.failedRows.map((f) => skip(f.row, null, sameIn));
              return revertedAlready(accountId, batchId, p.failedRows, planned, reversals.values()).map((s) =>
                skip(s.row, s.of, s.ofBatchId),
              );
            };
            let plannedIn = same;
            const skippedOf = (planned: readonly RowOutcome[]): SkippedRow[] => [
              ...skippedDuplicates(planned),
              ...skippedFailed(planned, plannedIn),
            ];
            // «Уже імпортовано» was read in the checks, before this write: the batch that had the file is locked while
            // the rows are bound to it, so its rollback (step C, which queues the restore) either finds them or comes
            // first — then the file is planned again without it (its rolled-back transactions are hidden from the plan)
            // and its rows are written, never lost as rows of a batch that was rolled back meanwhile.
            const bound = await ports.run(async (tx) => {
              if (same !== null) {
                const of = await tx.lockBatch(same);
                if (!of || of.state !== "applied") return false;
              }
              await tx.replaceSkipped(batchId, fileId, skippedOf(planned), only);
              return true;
            });
            if (!bound) {
              planned = await planOf(null);
              plannedIn = null;
              await ports.run((tx) => tx.replaceSkipped(batchId, fileId, skippedOf(planned), only));
            }
            // IMP-17@engine: a row whose operation the balance holds stays in the statement's closing figure. Read from
            // the plan that is written.
            for (const o of planned) {
              // The switch off: a «в обробці» row whose file was applied before, or whose operation the account has.
              if (!pendingOutsideBalance) {
                if (!p.pending.has(o.row)) continue;
                if (o.kind === "already-imported") inBalance.add(`${fileId}:${o.row}`);
                if (o.kind === "duplicate" && !o.merge)
                  pendingOf.set(fileId, [...(pendingOf.get(fileId) ?? []), o.of]);
                continue;
              }
              if (
                o.kind === "merge" ||
                (o.kind === "duplicate" && (o.merge || posted.has(o.of.toLowerCase())))
              )
                inBalance.add(`${fileId}:${o.row}`);
              // The same file applied before: which rows the balance holds is not planned now.
              if (o.kind === "already-imported" && p.pending.has(o.row)) inBalance.add(`${fileId}:*`);
            }
            // Kept before the write commits: a retry after a crash does not plan again.
            if (p.pending.size > 0)
              await ports.run((tx) => tx.saveInBalance(batchId, attemptId, [...inBalance]));
            const create: ImportedRowInput[] = [];
            for (const o of planned) {
              // IMP-01 FR 16: a «Невдала» row reverses the «в обробці» one of its operation — kept as a hidden record of
              // the reversal (no event of its own) the reversed one is merged into, so a rollback of this batch gives
              // it back. Nothing else of the row is written.
              if (o.kind === "revert") {
                const f = failedByRow.get(o.row)!;
                const reverts = { transactionId: o.reverts, amount: pendingAmounts.get(o.reverts)! };
                create.push(revertInput(fileId, accountId, f, reverts, pendingOutsideBalance));
                continue;
              }
              const r = byRow.get(o.row)!;
              // What is written: a new transaction (import, repeat, «Можливий дубль»); the row a manual one is merged
              // into (FR 5: merged with it, or a key match with it — a duplicate, still one operation in the balance);
              // the posted row in place of a pending one (FR 6). A duplicate of anything else, and «уже імпортовано», —
              // nothing.
              const link: Pick<
                ImportedRowInput,
                "mergeInto" | "replaces" | "ifUnlinked" | "doubtful"
              > | null =
                o.kind === "import" || o.kind === "repeat" || o.kind === "possible-duplicate"
                  ? // IMP-04@main-flows AC12: the doubtful pairs of a new transaction are stored with it.
                    o.doubtful
                    ? { doubtful: o.doubtful }
                    : {}
                  : o.kind === "merge"
                    ? { mergeInto: o.with }
                    : o.kind === "duplicate" && o.merge
                      ? { mergeInto: o.of, ifUnlinked: "skip" }
                      : o.kind === "replace"
                        ? { replaces: { transactionId: o.replaces, amount: pendingAmounts.get(o.replaces)! } }
                        : null;
              if (link === null) continue;
              create.push({
                ...importedRowInput(fileId, accountId, r, pendingOutsideBalance && !("mergeInto" in link)),
                ...link,
              });
            }
            // IMP-16@main-flows FR 3 (#1782): the wallets these rows add to an account that existed are recorded before
            // they are made (inside the write, another database), so a write that fails afterwards leaves the record.
            await recordAddedWallets(deps, ports, batchId, accountId, create, checked);
            fileProgress.planned(create.length);
            stopCheck();
            const written = await context.create(create, (handled) => {
              fileProgress.handled(handled);
              stopCheck();
            });
            const unlinked = [...written.unlinked];
            // IMP-04@main-flows FR 4 (#1798): a table row another row of the space already stands for (by its
            // fingerprint, written meanwhile by another import or a «Взяти») is not written: it is a duplicate of that
            // row, and, when that row is another batch's, kept with this batch's skipped rows (IMP-16 FR 7), so the
            // rollback of that batch restores it. The holder's batch is locked while the row is bound to it, as for
            // «уже імпортовано» above; one rolled back meanwhile — the rows are written again (its rows are gone now).
            const heldAt = new Map<number, string>();
            const boundHeld: SkippedRow[] = [];
            // `last`: a row held again after the retry is a duplicate of its holder (a live row: a kept one of a rolled-back
            // batch, too), never counted as written; bound only to a batch that stands.
            const bindHeld = async (
              held: ImportCreated["held"],
              last = false,
            ): Promise<ReadonlySet<string>> => {
              const others = [
                ...new Set(
                  held.flatMap((h) => (h.ofBatchId !== null && h.ofBatchId !== batchId ? [h.ofBatchId] : [])),
                ),
              ].sort();
              return ports.run(async (tx) => {
                const gone = new Set<string>();
                for (const id of others) {
                  const of = await tx.lockBatch(id);
                  if (!of || of.state !== "applied") gone.add(id);
                }
                for (const h of held) {
                  const ofGone = h.ofBatchId !== null && gone.has(h.ofBatchId);
                  if (ofGone && !last) continue;
                  heldAt.set(h.row, h.of);
                  if (!ofGone && h.ofBatchId !== null && h.ofBatchId !== batchId)
                    boundHeld.push({
                      batchFileId: fileId,
                      row: h.row,
                      accountId,
                      ofTransactionId: h.of,
                      ofBatchId: h.ofBatchId,
                    });
                }
                if (boundHeld.length > 0)
                  await tx.replaceSkipped(batchId, fileId, [...skippedOf(planned), ...boundHeld], only);
                return gone;
              });
            };
            const heldHere = written.held.filter((h) => h.fileId === fileId);
            if (heldHere.length > 0) {
              const gone = await bindHeld(heldHere);
              const again = new Set(
                heldHere.flatMap((h) => (h.ofBatchId !== null && gone.has(h.ofBatchId) ? [h.row] : [])),
              );
              if (again.size > 0) {
                const retried = await context.create(
                  create.filter((c) => c.fileId === fileId && again.has(c.row)),
                );
                unlinked.push(...retried.unlinked);
                // Held again (a third row took the fingerprint meanwhile): a duplicate of it, bound if its batch stands.
                const heldAgain = retried.held.filter((h) => h.fileId === fileId);
                if (heldAgain.length > 0) await bindHeld(heldAgain, true);
              }
            }
            // A link the other transaction no longer takes (it changed since the plan): a merge is written as
            // «Можливий дубль» of it, a replacement as a new transaction, a key match stays a duplicate (nothing written).
            const missed = new Set(unlinked.filter((u) => u.fileId === fileId).map((u) => u.row));
            for (const o of planned) {
              const holder = heldAt.get(o.row);
              if (holder !== undefined)
                outcomes.push({ row: o.row, occurrence: o.occurrence, kind: "duplicate", of: holder });
              else if (!missed.has(o.row)) outcomes.push(o);
              else if (o.kind === "merge")
                outcomes.push({
                  row: o.row,
                  occurrence: o.occurrence,
                  kind: "possible-duplicate",
                  candidates: [o.with],
                });
              else if (o.kind === "replace")
                outcomes.push({
                  row: o.row,
                  occurrence: o.occurrence,
                  kind: o.occurrence > 1 ? "repeat" : "import",
                });
              else if (o.kind === "duplicate")
                outcomes.push({ row: o.row, occurrence: o.occurrence, kind: "duplicate", of: o.of });
              // IMP-01 FR 16: the «в обробці» one changed since the plan read it: nothing reversed (the row stays «Невдала»).
              else if (o.kind === "revert") continue;
              else outcomes.push(o);
            }
            fileProgress.end();
          }
          const counted: Record<string, number> = { ...outcomeCounts(outcomes) };
          counted["excluded"] = prepared.reduce((n, p) => n + p.excluded, idleExcluded);
          counted["zero"] = prepared.reduce((n, p) => n + p.zero, 0);
          counted["failed"] = prepared.reduce((n, p) => n + p.failed, 0);
          counted["files"] = prepared.length;
          // Kept before the write commits, so it is there whenever the rows are.
          finishing = finishPlan(checked, prepared, pendingOutsideBalance, inBalance, pendingOf);
          const plan = finishing;
          await ports.run((tx) => tx.saveFinish(batchId, attemptId, plan));
          // Read directly, not from the last save: a stop asked in the last second is not lost. Last, so it
          // comes as close to the commit as it can; the kept finish goes with the attempt that is given up.
          if (await ports.run((tx) => tx.stopAsked(batchId, attemptId))) throw new ApplyStopped();
          return checkedResult({ counts: counted }).counts;
        },
      )
    ).counts;
  } catch (error) {
    // The attempt was given up (a refused request of it, or the recovery) before this write: nothing written; try again.
    if (error instanceof ImportWriteVoided) throw new BatchStateErrorFor("applied");
    if (!refusedWrite(error)) throw error;
    const settled = await giveUp(deps, ports, batchId, attemptId, accountIds);
    // Written meanwhile by a request that joined this attempt: the apply is finished with its counts.
    if (!settled) throw error;
    counts = settled;
    // This request's plan was not written.
    finishing = undefined;
  }

  // IMP-17 FR 3, FR 4: each file's closing balance and the user's choice are kept with the batch and queued in the
  // transaction that ends the apply (statements.ts), so a rollback of the apply leaves no job and a crash after the
  // commit loses none. An earlier try wrote the rows: what it kept, never judged again from the account it changed.
  let plan = finishing;
  if (!plan) {
    const kept = (await ports.run((tx) => tx.application(batchId)))?.result;
    plan = kept?.finish;
    if (!plan) {
      // Nothing kept (started by an earlier version): made now, with what that try planned.
      for (const key of kept?.inBalance ?? []) inBalance.add(key);
      plan = finishPlan(checked, prepared, pendingOutsideBalance, inBalance);
    } else plan = await withoutOvertaken(plan, ports.statementState);
  }
  const { statements, balances } = plan;

  // G3 part 2: the balances for today, now that the rows are in the journal's way — each account dates its «Початковий
  // залишок» at its first transaction. Idempotent, so a retried or joined apply sets the same figure again.
  let given: GivenBalances | undefined;
  if (balances.length > 0) {
    let left: readonly BalanceToSet[] = balances;
    const own = { ...ports, ...overBatchAlone(ports, batchId, plan, !finishing) };
    counts = {
      ...counts,
      ...(await setBatchBalances(deps, own, batchId, balances, (l) => (left = l))),
    };
    const saidAt = (await ports.run((tx) => tx.application(batchId)))?.appliedAt ?? deps.now();
    given = await givenBalances(own, batchId, actorId, saidAt, balances, left);
  }
  const without = withoutBalance(checked.creates, balances);
  if (without > 0) counts = { ...counts, "accounts-without-balance": without };

  // C: the counts, once; the audit entry (IMP-04 FR 10).
  const finished = await finish(
    deps,
    ports.run,
    batchId,
    attemptId,
    counts,
    actorId,
    statements,
    plan.system,
    plan.chosen,
    given,
  );
  // ENG-09@engine FR 1: only the apply that wrote the batch tells memory; the rows are written whatever becomes of it.
  if (memory && finished.result.first)
    for (const { accountId, fileId, source, confirmed } of remembering)
      try {
        const told = await memory.remember(accountId, actorId, source, confirmed);
        // A source remembered before has its row already.
        if (told.kind !== "repeat")
          await memory.record({
            batchId,
            fileId,
            accountId,
            formatId: told.formatId,
            formatVersion: told.version,
            fields: Object.keys(confirmed.fields),
            corrected: told.corrected,
          });
      } catch (error) {
        memory.failed(error);
      }
  // IMP-03 FR 15, AC15: which card payments named a full own number in the original text (before the mask) — read only
  // now, so a failure here never touches the apply (the lines are flagged for review instead).
  const ownSources = await ownSourcesOf(ports, prepared);
  return {
    ...finished,
    result: {
      ...finished.result,
      ...(ownSources.length === 0 ? {} : { ownSources }),
    },
  };
}

/**
 * IMP-08@main-flows FR 8 (G3): records the accounts the batch is about to make, then makes each (idempotent by its
 * derived id: a retried or a concurrent apply finds the account the first try made). The module accounts refusing one —
 * invalid data, or the space has the account already — is {@link ApplyAccountRefused}: the batch rows are not written. Accounts made before the refusal remain (each is its own
 * accounts transaction); a retry finds them by their derived id.
 */
async function makeAccounts(
  deps: Deps,
  ports: Pick<ApplyPorts, "run" | "createAccount">,
  checked: Pick<Checked, "batch" | "started">,
  creates: readonly AccountToCreate[],
  balances: readonly BalanceToSet[],
): Promise<void> {
  if (!ports.createAccount) throw new Error("The apply is not wired to make accounts");
  const at = deps.now();
  const batchId = checked.batch.id;
  await ports.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    // Read again, decided anew or finished (and perhaps cancelled) since the checks: no account of the old reading is
    // made. Another apply of the same checks moved the version by one (step A joins it).
    const joined = batch.version === checked.batch.version + 1 && (await tx.application(batchId))?.inProgress;
    if (!checked.started && batch.version !== checked.batch.version && !joined)
      throw new BatchStateErrorFor(batch.state);
    await tx.recordCreatedAccounts(batchId, creates, at);
  });
  for (const c of creates) {
    const id = c.accountId.toLowerCase();
    const toCome = [
      ...new Set(balances.filter((b) => b.accountId.toLowerCase() === id).map((b) => b.currency)),
    ];
    const made = await ports.createAccount({
      ...c,
      ...(toCome.length > 0 ? { balancesToCome: toCome } : {}),
    });
    if (made.kind === "invalid") throw new ApplyAccountRefused(c.fileId, c.key, "account-invalid");
    if (made.kind === "duplicate") throw new ApplyAccountRefused(c.fileId, c.key, "account-duplicate");
  }
}

/**
 * IMP-08@main-flows FR 9, FR 10 (G3 part 3): records the categories the batch is about to make (with whether the batch
 * makes their group), then makes each — idempotent by its derived id, never changing a category that exists. The
 * categories module refusing one (the space has the name, or the group is not usable) is {@link ApplyCategoryRefused}:
 * the batch rows are not written; categories made before it remain and a retry finds them by their ids.
 */
/**
 * BUD-01@main-flows FR 4 (G6 part 2), G15 part 1: the rows of a file with the category the file names for each
 * (`fileCategoryId`), from the batch's decisions — the apply's and, with `lenient`, the restore's (#1724: the rows a
 * rollback brought back get the category from the file again). `lenient`: a category the space no longer has is left
 * out (the row stays without one) instead of refusing the batch; no port to check with — none is taken.
 */
export async function withFileCategories<T extends { readonly rows: readonly ApplyRow[] }>(
  ports: { readonly matchCategories?: ApplyPorts["matchCategories"] },
  fileId: string,
  merged: T,
  events: readonly { readonly category?: string | null; readonly subcategory?: string | null }[],
  categories: readonly CategoryToCreate[],
  choices: FileCategoryChoices,
  lenient = false,
): Promise<T> {
  const made = new Map(categories.filter((c) => c.fileId === fileId).map((c) => [c.key, c.categoryId]));
  const { targets, transfers } = choices.off.has(fileId)
    ? { targets: new Map<string, string>(), transfers: new Set<string>() }
    : await categoryTargets(ports, fileId, merged.rows, events, made, choices, lenient);
  if (targets.size === 0) return merged;
  return {
    ...merged,
    rows: merged.rows.map((r) => {
      const id = r.fileCategoryKey === undefined ? undefined : targets.get(r.fileCategoryKey);
      if (id === undefined) return r;
      // IMP-03@main-flows AC3, FIN-03@main-flows AC8: a row of the user's table whose label the «Категорії» step
      // matched with the space's «Переказ» is marked as a transfer, as a transfer column's mark does.
      return {
        ...r,
        fileCategoryId: id,
        ...(r.fromTable === true && transfers.has(id) ? { tableTransfer: true as const } : {}),
      };
    }),
  };
}

/**
 * G15 part 1: the category of the space each label of the file's rows goes to — the ones the batch makes, the ones the
 * person mapped (each must be the space's own: else {@link ApplyCategoryRefused}) and the sure matches of the labels
 * nobody decided. Nothing is written.
 */
async function categoryTargets(
  ports: { readonly matchCategories?: ApplyPorts["matchCategories"] },
  fileId: string,
  rows: readonly { readonly fileCategoryKey?: string }[],
  events: readonly { readonly category?: string | null; readonly subcategory?: string | null }[],
  made: ReadonlyMap<string, string>,
  choices: FileCategoryChoices,
  lenient = false,
): Promise<{ readonly targets: Map<string, string>; readonly transfers: Set<string> }> {
  const targets = new Map(made);
  const transfers = new Set<string>();
  const mapped = choices.mapped.get(fileId) ?? new Map<string, string>();
  const decided = choices.decided.get(fileId) ?? new Set<string>();
  const present = new Set(rows.flatMap((r) => (r.fileCategoryKey === undefined ? [] : [r.fileCategoryKey])));
  // The labels of the rows, once each, by key (the first spelling in the file).
  const labels = new Map<string, string>();
  for (const e of events) {
    const label = fileCategoryLabel(e);
    const key = fileCategoryKey(e);
    if (label !== null && key !== null && present.has(key) && !labels.has(key)) labels.set(key, label);
  }
  const open = [...labels].filter(([key]) => !decided.has(key)).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (mapped.size === 0 && open.length === 0 && !(lenient && made.size > 0)) return { targets, transfers };
  if (!ports.matchCategories) {
    if (lenient) return { targets: new Map(), transfers };
    if (mapped.size > 0) throw new Error("The apply is not wired to map categories");
    return { targets, transfers };
  }
  const ids = [...new Set([...mapped.values(), ...(lenient ? made.values() : [])])].sort();
  const found = await ports.matchCategories(
    open.map(([, label]) => label),
    ids,
  );
  const usable = new Set(found.named.map((n) => n.id));
  for (const n of found.named) if (n.transfer === true) transfers.add(n.id);
  for (const [key, id] of [...mapped].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (!usable.has(id)) {
      if (lenient) continue;
      throw new ApplyCategoryRefused(fileId, key, "category-invalid");
    }
    targets.set(key, id);
  }
  if (lenient) for (const [key, id] of made) if (!usable.has(id) && !mapped.has(key)) targets.delete(key);
  for (const [i, [key]] of open.entries()) {
    const m = found.matches[i];
    if (m?.kind === "same" && m.categoryId !== null) {
      targets.set(key, m.categoryId);
      if (m.transfer === true) transfers.add(m.categoryId);
    }
  }
  return { targets, transfers };
}

async function makeCategories(
  deps: Deps,
  ports: Pick<ApplyPorts, "run" | "createCategory">,
  batchId: string,
  creates: readonly CategoryToCreate[],
): Promise<void> {
  if (!ports.createCategory) throw new Error("The apply is not wired to make categories");
  const at = deps.now();
  await ports.run((tx) =>
    tx.recordCreatedCategories(
      batchId,
      creates.map((c) => ({
        fileId: c.fileId,
        key: c.key,
        categoryId: c.categoryId,
        groupId: c.group.id,
        groupMade: c.group.kind === "new",
      })),
      at,
    ),
  );
  for (const c of creates) {
    const made = await ports.createCategory({ id: c.categoryId, name: c.name, group: c.group });
    if (made.kind === "invalid") throw new ApplyCategoryRefused(c.fileId, c.key, "category-invalid");
    if (made.kind === "duplicate") throw new ApplyCategoryRefused(c.fileId, c.key, "category-duplicate");
    // Made now: the record names the group it was made in (a refused try may have recorded the group decided then).
    if (made.kind === "created")
      await ports.run((tx) =>
        tx.recordCreatedCategories(
          batchId,
          [
            {
              fileId: c.fileId,
              key: c.key,
              categoryId: c.categoryId,
              groupId: c.group.id,
              groupMade: c.group.kind === "new",
            },
          ],
          at,
          true,
        ),
      );
  }
}

/**
 * IMP-16@main-flows FR 3 (#1782): records the wallets the rows `create` add to `accountId` (an account that existed
 * before the batch; one the batch makes is taken away whole). A recorded row stays on a retry, though the wallet exists
 * by then and adds nothing. A failure of the account read is not swallowed: the write does not start.
 */
async function recordAddedWallets(
  deps: Deps,
  ports: Pick<ApplyPorts, "run" | "walletCurrencies">,
  batchId: string,
  accountId: string,
  create: readonly Pick<ImportedRowInput, "amount">[],
  checked: Pick<Checked, "creates" | "addCurrencies">,
): Promise<void> {
  if (!ports.walletCurrencies || create.length === 0) return;
  const id = accountId.toLowerCase();
  if (checked.creates.some((c) => c.accountId.toLowerCase() === id)) return;
  const decided = Object.entries(checked.addCurrencies).find(([k]) => k.toLowerCase() === id)?.[1] ?? [];
  const wallets = walletsAdded(
    accountId,
    await ports.walletCurrencies(accountId),
    create.map((r) => r.amount.currency),
    decided,
  );
  if (wallets.length === 0) return;
  const at = deps.now();
  await ports.run((tx) => tx.recordAddedWallets(batchId, wallets, at));
}

/**
 * IMP-08@main-flows FR 8, IMP-02@main-flows FR 1 (G3 part 2): an account whose rows hold more than one currency is made
 * multi-currency — the decision's currency first, one wallet for each other currency of its rows (sorted, so the same
 * batch always asks the same). Rows of other files going to the same account count too.
 */
export function withRowCurrencies(
  creates: readonly AccountToCreate[],
  prepared: readonly { file: ReadyFile; rows: readonly ApplyRow[] }[],
): readonly AccountToCreate[] {
  const seen = new Map<string, Set<string>>();
  for (const p of prepared) {
    const set = seen.get(p.file.review.accountId) ?? new Set<string>();
    for (const r of p.rows) set.add(r.amount.currency);
    seen.set(p.file.review.accountId, set);
  }
  return creates.map((c) => {
    const found = [...(seen.get(c.accountId) ?? [])].sort();
    // IMP-08@main-flows FR 7: an account in several currencies is made in one its rows really have.
    const currency = c.several && found.length > 0 && !found.includes(c.currency) ? found[0]! : c.currency;
    return { ...c, currency, otherCurrencies: found.filter((x) => x !== currency) };
  });
}

/** The files' plans again, now with what their accounts hold: an older file sets no balance. */
async function withAccountStates(checked: Checked, read: ApplyPorts["statementState"]): Promise<Checked> {
  const states = await balanceStates(
    checked.files.map((f) => f.plan),
    read,
  );
  if (states.size === 0) return checked;
  const settled = new Map(checked.knowing(states).map((plan) => [plan.fileId, plan]));
  return {
    ...checked,
    files: checked.files.map((file) => {
      const plan = settled.get(file.plan.fileId);
      return file.plan.balanceAuto && plan
        ? { ...file, plan: { ...file.plan, balance: plan.balance, balanceAuto: plan.balanceAuto! } }
        : file;
    }),
  };
}

/**
 * IMP-17@engine: the balances the server gives by itself. A file older than what its account holds leaves no statement at
 * all. An account the batch makes takes the file's closing balance as its opening one computed back (unless the person
 * typed one), so no adjustment is made of it. `today` — where the account's figure for today is not that closing balance;
 * a made account takes a figure named there also where no mismatch asked for one.
 */
function autoBalances(
  checked: Pick<Checked, "files" | "creates" | "balances">,
  statements: readonly StatementBalance[],
  today: TodayFigures = new Map(),
): {
  balances: readonly BalanceToSet[];
  statements: readonly StatementBalance[];
  /** The files those balances are taken from. */
  given: readonly string[];
} {
  const from: string[] = [];
  const auto = new Map(checked.files.map((f) => [f.plan.fileId, f.plan.balanceAuto]));
  const made = new Set(checked.creates.map((c) => c.accountId.toLowerCase()));
  const typed = new Set(checked.balances.map((b) => `${b.accountId.toLowerCase()}:${b.currency}`));
  const balances: BalanceToSet[] = [];
  const left = statements.flatMap((statement) => {
    const how = auto.get(statement.batchFileId);
    if (how === "keep-newer") return [];
    if (!made.has(statement.accountId.toLowerCase())) return [statement];
    const given = today.get(statement.batchFileId);
    // IMP-08@main-flows FR 8: such a file offers no balance, so a made account takes its figure for today from here.
    if (how !== "update" && (how !== undefined || typeof given !== "string")) return [statement];
    const { accountId, currency, closing } = statement;
    const amount = given === undefined ? closing : given;
    if (amount !== null && !typed.has(`${accountId.toLowerCase()}:${currency}`)) {
      balances.push({ accountId, currency, amount });
      from.push(statement.batchFileId);
    }
    return [{ ...statement, choice: null }];
  });
  return { balances, statements: left, given: from };
}

/** What the finish records, from the checks and the rows as planned. */
function finishPlan(
  checked: Pick<Checked, "files" | "creates" | "balances" | "decisions">,
  prepared: readonly { file: ReadyFile; rows: readonly ApplyRow[]; pending: ReadonlyMap<number, string> }[],
  pendingOutsideBalance: boolean,
  inBalance: ReadonlySet<string>,
  pendingOf: ReadonlyMap<string, readonly string[]> = new Map(),
): FinishPlan {
  const printed = statementBalances(
    prepared.map((p) => p.file),
    checked.decisions,
  );
  // IMP-17@engine: an account the batch makes takes such a closing balance as its own, the opening one computed back.
  const { statements, today } = pendingOutsideBalance
    ? { statements: withoutPending(printed, prepared, inBalance), today: undefined }
    : withPendingPosted(printed, prepared, inBalance, pendingOf);
  const made = autoBalances(checked, statements, today);
  return {
    statements: made.statements,
    balances: [...checked.balances, ...made.balances],
    system: systemAnswers(prepared.map((p) => p.file.plan)),
    chosen: checked.files.flatMap(({ plan }) =>
      plan.balanceAuto && plan.balance ? [{ fileId: plan.fileId, choice: plan.balance }] : [],
    ),
    given: made.given,
    rowsTo: Object.fromEntries(
      prepared.flatMap(({ file, rows }) => {
        const last = rows
          .map((r) => r.date)
          .sort()
          .at(-1);
        return last === undefined ? [] : [[file.review.batchFileId, last]];
      }),
    ),
  };
}

/**
 * IMP-17@engine FR 6: a kept plan is finished later than it was judged. A file's balance is left out when its account has
 * newer data by now: it never overwrites them. What the server chose by itself (an «update», the opening balance of an
 * account the batch made) gives way to a newer operation or balance; an «update» the person chose only to a newer
 * balance (IMP-17@poc FR 3) — later operations, the batch's own other files among them, stand on top of it.
 */
async function withoutOvertaken(plan: FinishPlan, read: ApplyPorts["statementState"]): Promise<FinishPlan> {
  if (!read) return plan;
  const auto = new Set(plan.chosen.flatMap((c) => (c.choice === "update" ? [c.fileId] : [])));
  const given = new Set(plan.given);
  const overtaken = new Set<string>();
  const stale = new Set<BalanceToSet>();
  for (const s of plan.statements) {
    // A typed balance is not the file's: set as before.
    // A plan kept before `given` was: the file the server chose, told by its figure.
    const taken = plan.given ? given.has(s.batchFileId) : auto.has(s.batchFileId);
    const own = taken
      ? plan.balances.find(
          (b) =>
            b.accountId === s.accountId &&
            b.currency === s.currency &&
            (plan.given !== undefined || b.amount === s.closing),
        )
      : undefined;
    if (s.choice !== "update" && !own) continue;
    const state = await read(s.accountId, s.currency);
    // What the server chose by itself gives way to an operation too; the batch's own rows are no newer data, also where
    // a «в обробці» one is dated after the statement.
    const byServer = own !== undefined || auto.has(s.batchFileId) || state?.balanceOn === undefined;
    const rowsTo = plan.rowsTo?.[s.batchFileId] ?? "";
    const newest = (byServer ? state?.latest : state?.balanceOn) ?? "";
    if (newest <= (byServer && rowsTo > s.end ? rowsTo : s.end)) continue;
    overtaken.add(s.batchFileId);
    if (own) stale.add(own);
  }
  if (overtaken.size === 0) return plan;
  return {
    ...plan,
    statements: plan.statements.filter((s) => s.choice !== "update" || !overtaken.has(s.batchFileId)),
    balances: plan.balances.filter((b) => !stale.has(b)),
    chosen: plan.chosen.map((c) => (overtaken.has(c.fileId) ? { ...c, choice: "keep" as const } : c)),
  };
}

/** The accounts the batch makes that no balance was given for (a count of the result, FR 8: the balance is incomplete). */
export function withoutBalance(
  creates: readonly AccountToCreate[],
  balances: readonly BalanceToSet[],
): number {
  const given = new Set(balances.map((b) => b.accountId));
  return new Set(creates.map((c) => c.accountId).filter((id) => !given.has(id))).size;
}

/** IMP-17 FR 3, FR 4: the files that print a closing balance and the date it is at (the statement's end). */
export function statementBalances(
  files: readonly ReadyFile[],
  decisions: readonly Decided[] = [],
): StatementBalance[] {
  const out: StatementBalance[] = [];
  for (const { review, plan } of files) {
    // IMP-15 FR 4: the printed balance of a file with several accounts belongs to none of them (per account: a later part, it needs a step for each account — migration 0023).
    if (plan.accounts) continue;
    const { bounds } = review.checks;
    const currency = balanceCurrency(review, decisions);
    if (!bounds.end || bounds.closing === null || !currency) continue;
    // IMP-17 FR 3 (#2492): a balance of unknown meaning goes to the account only by the person's explicit choice.
    if (bounds.balanceUnclear && !plan.balance) continue;
    out.push({
      batchFileId: review.batchFileId,
      accountId: review.accountId,
      end: bounds.end,
      closing: bounds.closing,
      currency,
      choice: plan.balance,
    });
  }
  return out;
}

/** The old reading's equation (opening + every row, the «в обробці» ones too, = closing) proves this closing balance. */
function holdsPending(checks: FileReview["checks"] | undefined, closing: Money): boolean {
  const equation = checks?.controls.find((c) => c.kind === "balance-equation");
  return equation?.status === "verified" && closing.equals(Money.of(equation.declared!, closing.currency));
}

/** By file: the figure an account the batch makes takes for today; null — none. Absent — the statement's closing. */
type TodayFigures = ReadonlyMap<string, string | null>;

/**
 * IMP-08@main-flows FR 8, IMP-17@engine, with «в обробці» rows written into the balance (the switch off): what each
 * statement hands its account, and what an account the batch makes takes for today. The new engine's closing balance
 * which agrees leaves those rows out: the statement takes the ones brought in up to its end, the figure for today every
 * one (the closing balance alone where the person left them all out: the file still offers nothing). A closing balance not shown to hold them or to leave them out is handed as printed and is no figure for today;
 * nor is any where another file of the account brings such rows in, or one ends after the file which does.
 */
export function withPendingPosted(
  statements: readonly StatementBalance[],
  prepared: readonly { file: ReadyFile; rows: readonly ApplyRow[] }[],
  /** The rows (`file:row`) of a file applied before: the balance holds what that apply gave. */
  appliedBefore: ReadonlySet<string> = new Set(),
  /** By file: the transactions the account had already for «в обробці» rows. */
  had: ReadonlyMap<string, readonly string[]> = new Map(),
): { readonly statements: readonly StatementBalance[]; readonly today: TodayFigures } {
  const today = new Map<string, string | null>();
  const held = statements.flatMap((statement) => {
    const { batchFileId, accountId, currency, end } = statement;
    const pendingOf = (rows: readonly ApplyRow[]) =>
      rows.filter((r) => r.bankStatus === "processing" && r.amount.currency === currency);
    const found = prepared.find((p) => p.file.review.batchFileId === batchFileId)!;
    const others = prepared.filter(
      (p) => p.file.review.accountId === accountId && p.file.review.batchFileId !== batchFileId,
    );
    const own = pendingOf(found.rows);
    const { checks } = found.file.review;
    const leftOut = !!checks.engine && !checks.flags.some(({ code }) => code === "checksum-mismatch");
    const printed = Money.of(statement.closing, currency);
    const plus = (rows: readonly ApplyRow[]) =>
      rows.reduce((sum, r) => sum.plus(r.amount), printed).toDecimalString();
    if (others.some((p) => pendingOf(p.rows).length > 0)) today.set(batchFileId, null);
    else if (own.length > 0 || (leftOut && checks.bounds.pendingRows)) {
      // The other file's closing balance is the later one, and it is no figure for today either.
      if (others.some((p) => (p.file.review.checks.bounds.end ?? "") > end)) today.set(batchFileId, null);
      else if (leftOut) today.set(batchFileId, plus(own));
      else if (!holdsPending(checks, printed)) today.set(batchFileId, null);
    }
    const upToEnd = leftOut ? own.filter((r) => r.date <= end) : [];
    // The printed figure says nothing of what that apply added: the rows alone move the balance.
    if (upToEnd.some((r) => appliedBefore.has(`${batchFileId}:${r.row}`))) return [];
    if (!leftOut || own.length === 0) return [statement];
    // Every row, whatever its date: the balance step sums them by the date each operation has then.
    const outside = {
      printed: statement.closing,
      rows: own.map((r) => r.row),
      of: had.get(batchFileId) ?? [],
    };
    return [{ ...statement, closing: upToEnd.length > 0 ? plus(upToEnd) : statement.closing, outside }];
  });
  return { statements: held, today };
}

/**
 * IMP-17@engine, IMP-01@engine FR 3: where the file's own figures show that its closing balance holds the «в обробці»
 * rows (opening + every row, the pending ones too, = closing), the account takes it without those the balance does not
 * hold; a closing the file does not prove is kept as printed.
 */
function withoutPending(
  statements: readonly StatementBalance[],
  prepared: readonly { file: ReadyFile; pending: ReadonlyMap<number, string> }[],
  inBalance: ReadonlySet<string>,
): StatementBalance[] {
  return statements.flatMap((statement) => {
    const found = prepared.find((p) => p.file.review.batchFileId === statement.batchFileId);
    const closing = Money.of(statement.closing, statement.currency);
    if (!holdsPending(found?.file.review.checks, closing)) return [statement];
    // The file's figure was handed over by the apply that brought its rows in; it is not taken twice.
    if (inBalance.has(`${statement.batchFileId}:*`)) return [];
    const held = [...found!.pending].reduce(
      (sum, [row, amount]) =>
        inBalance.has(`${statement.batchFileId}:${row}`)
          ? sum
          : sum.plus(Money.of(amount, statement.currency)),
      Money.zero(statement.currency),
    );
    return [{ ...statement, closing: closing.minus(held).toDecimalString() }];
  });
}

/** FR 15, AC15: the keys of the incoming lines whose unmasked text names a full own number; [] on none or a failure. */
export async function ownSourcesOf(
  ports: Pick<ApplyPorts, "ownSources">,
  prepared: readonly { file: ReadyFile; rows: readonly ApplyRow[]; raw: ReadonlyMap<number, string> }[],
): Promise<readonly string[]> {
  if (!ports.ownSources) return [];
  const lines = prepared.flatMap((p) =>
    p.rows.flatMap((r) => {
      const rawText = p.raw.get(r.row);
      return rawText === undefined
        ? []
        : [
            {
              rawText,
              accountId: p.file.review.accountId,
              date: r.date,
              amount: r.amount,
            },
          ];
    }),
  );
  if (lines.length === 0) return [];
  try {
    return await ports.ownSources(lines);
  } catch {
    return [];
  }
}

/**
 * #654: the daily recovery of applies stuck «in progress» (their request ended after step A, nobody retried) in one
 * space, at most `STUCK_PER_RUN` of them started over `STUCK_AFTER_MS` ago: each is settled with module transactions —
 * written (a crash after B) — finished with the write's counts and its audit entry by the person who applied it; not
 * written — given up, the batch back in its state (no write of that attempt can follow). Returns how many were settled
 * and how many could not be (module transactions did not answer, or the finish failed: left «in progress» for the next
 * run; #655 — counted, never silent).
 */
export async function recoverStuckApplications(
  deps: Deps,
  ports: Pick<ApplyPorts, "run" | "settle" | "statementState"> & {
    /** Issue #1653 item 1: the balance ports for the person who applied (module accounts); absent — none are set. */
    readonly balances?: (
      actorId: string,
    ) => Pick<ApplyPorts, "setOpeningBalance" | "openingBalanceOf" | "balanceSnapshot">;
  },
): Promise<Handed<{ readonly settled: number; readonly failed: number }>> {
  const before = new Date(deps.now().getTime() - STUCK_AFTER_MS);
  const stuck = await ports.run((tx) => tx.stuckApplications(before, STUCK_PER_RUN));
  const handOffs: BatchHandOff[] = [];
  let settled = 0;
  let failed = 0;
  for (const a of stuck) {
    let balances: readonly BalanceToSet[] = [];
    const accountIds = await ports.run(async (tx) => {
      const reviews = await tx.reviews(a.batchId);
      const decisions = await tx.decisions(a.batchId);
      balances = balancesToSet(reviews, decisions);
      return [
        ...reviews.flatMap((r) => (r.accountId === null ? [] : [r.accountId])),
        // IMP-15: the accounts a file with several was decided to go to.
        ...decisions.flatMap(({ decision: d }) =>
          d.kind === "file-account" && d.action === "existing" && d.accountId ? [d.accountId] : [],
        ),
        // IMP-08@main-flows FR 8: the accounts this batch made, and the ones a file with none bound was decided to go to.
        ...accountsToCreate(reviews, decisions).map((c) => c.accountId),
      ];
    });
    const counts = await giveUp(deps, ports, a.batchId, a.attemptId, accountIds);
    if (counts === undefined) {
      failed += 1;
      continue;
    }
    if (counts) {
      // What the apply kept for its finish, read before the finish drops it; unreadable — left for the next run.
      const stored = await ports.run((tx) => tx.application(a.batchId)).catch(() => null);
      if (!stored) {
        failed += 1;
        continue;
      }
      const kept = stored.result.finish;
      // What the accounts hold now is not known: left for the next run, never set over newer data.
      const plan = kept && (await withoutOvertaken(kept, ports.statementState).catch(() => null));
      if (plan === null) {
        failed += 1;
        continue;
      }
      const figures = plan?.balances ?? balances;
      // Issue #1653 item 1: the apply that crashed after its rows were written never set the batch's balances; the
      // recovery does (idempotent: a figure set already is corrected to itself, the earlier value kept stays the first).
      const asked = ports.balances?.(a.appliedBy) ?? {};
      const own = { ...asked, ...(plan && overBatchAlone(asked, a.batchId, plan, true)) };
      // Told nothing (a failure): every figure is left for its step.
      let left: readonly BalanceToSet[] = figures;
      const set = await setBatchBalances(
        deps,
        { run: ports.run, ...own },
        a.batchId,
        figures,
        (l) => (left = l),
      ).catch(() => ({}));
      const done = await finish(
        deps,
        ports.run,
        a.batchId,
        a.attemptId,
        { ...counts, ...set },
        a.appliedBy,
        plan?.statements ?? [],
        plan?.system ?? "",
        plan?.chosen ?? [],
        await givenBalances(own, a.batchId, a.appliedBy, a.appliedAt, figures, left),
      ).catch(() => null);
      if (!done) {
        failed += 1;
        continue;
      }
      handOffs.push(...done.handOffs);
    }
    settled += 1;
  }
  return { result: { settled, failed }, handOffs };
}
