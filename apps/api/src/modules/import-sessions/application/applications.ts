import type { ApplyProgress } from "./apply-progress.ts";
import type { BalanceToSet } from "./opening-balances.ts";
import type { StatementBalance } from "./statements.ts";

/**
 * The idempotent apply of a batch (IMP-04@PoC FR 7; wave 2 row 43; the apply step, apply.ts): one stored result per
 * batch. The apply stores it «in progress» before module transactions writes the rows and finishes it with the counts
 * after (#637: a crash between them is finished by the next apply); every later apply gets the stored one back.
 */

/**
 * What the finish records beside the counts, made from the rows as they were planned. Ids, codes and decimal strings;
 * never part of an answer, a log or an error.
 */
export interface FinishPlan {
  readonly statements: readonly StatementBalance[];
  /** The balances for today: typed, and those the server gives by itself. */
  readonly balances: readonly BalanceToSet[];
  /** The answers the system gave (`systemAnswers`). */
  readonly system: string;
  /** The balance choices the server made where nothing was asked. */
  readonly chosen: readonly { readonly fileId: string; readonly choice: "update" | "keep" }[];
  /** The files the server took a made account's balance for today from (with «в обробці» rows it is not their closing). */
  readonly given?: readonly string[];
  /** By file: the date of its last row written, which may be later than the statement's end («в обробці» rows). */
  readonly rowsTo?: Readonly<Record<string, string>>;
}

/** Counts by outcome (duplicate-matching `ROW_OUTCOMES`, `outcomeCounts`) and the apply step's own counts. */
export interface ApplicationResult {
  readonly counts: Readonly<Record<string, number>>;
  /** Only while «in progress» (IMP-08@main-flows FR 13); the finished result has none. */
  readonly progress?: ApplyProgress;
  /** Only while «in progress» (IMP-17@engine): `fileId:row` of the rows the account's balance holds. */
  readonly inBalance?: readonly string[];
  /** Only while «in progress» (IMP-08@main-flows FR 13): the person asked to stop this write. */
  readonly stop?: true;
  /** Only while «in progress» (IMP-17@engine): kept before the rows commit, so a crashed apply is finished whole. */
  readonly finish?: FinishPlan;
}

export interface StoredApplication {
  readonly batchId: string;
  readonly result: ApplicationResult;
  readonly appliedBy: string;
  readonly appliedAt: Date;
  /** The rows are being written (apply.ts step B); the counts come when they are. */
  readonly inProgress: boolean;
  /** The batch's state before the apply started; null — stored before it was kept. */
  readonly fromState?: "parsed" | "needs-review" | null;
  /** The attempt that started it (#654): every request that joins it writes under this id. */
  readonly attemptId: string;
  /**
   * IMP-03@PoC FR 16, AC12: when the last pairing after the finished apply failed (the step «Результат» offers «Шукати
   * пари знову»); null or absent — it did not fail.
   */
  readonly pairingFailedAt?: Date | null;
}

/** At most this many counts; a name is lower-case words with hyphens. */
export const APPLICATION_COUNTS_MAX = 32;
const COUNT_NAME = /^[a-z][a-z-]{0,39}$/u;

export class ApplicationResultError extends Error {
  constructor() {
    super("The result of the apply is not a set of counts");
    this.name = "ApplicationResultError";
  }
}

/** The result as stored: only named non-negative whole counts (no text of rows, ARC-11). */
export function checkedResult(result: ApplicationResult): ApplicationResult {
  const entries = Object.entries(result.counts);
  if (
    entries.length > APPLICATION_COUNTS_MAX ||
    entries.some(([name, n]) => !COUNT_NAME.test(name) || !Number.isSafeInteger(n) || n < 0)
  )
    throw new ApplicationResultError();
  return { counts: Object.fromEntries(entries) };
}

/**
 * IMP-16@PoC FR 7: a row of an applied batch that was skipped as a duplicate of a transaction of another import batch
 * (module transactions), kept so the row can be written when that batch is rolled back. Ids and the row's key only.
 */
export interface SkippedRow {
  readonly batchFileId: string;
  readonly row: number;
  readonly accountId: string;
  /** The transaction the row duplicated; null — the row is of a file the batch `ofBatchId` already brought in whole («уже імпортовано»). */
  readonly ofTransactionId: string | null;
  readonly ofBatchId: string;
}

/** The skipped rows of the batches of one space (migration 0015). */
export interface SkippedTx {
  /**
   * The apply's skipped rows of one file, replacing an earlier attempt's; with `accountId` (a file with several accounts,
   * IMP-15: each part is written on its own) only that account's.
   */
  replaceSkipped(
    batchId: string,
    batchFileId: string,
    rows: readonly SkippedRow[],
    accountId?: string,
  ): Promise<void>;
  /** The batch's skipped rows removed (its apply was given up). */
  dropSkipped(batchId: string): Promise<void>;
  /** The rows of other batches skipped as duplicates of the batch's transactions and not written since. */
  skippedOf(ofBatchId: string): Promise<readonly (SkippedRow & { readonly batchId: string })[]>;
  /** The rows of other applied batches waiting for the rollback of the batch (the dialog's warning, IMP-16 FR 7). */
  skippedCountOf(ofBatchId: string): Promise<number>;
  /**
   * The row is a duplicate of another transaction now (the original was rolled back, a later import or an earlier
   * restore brought the operation in): it is skipped again, as a duplicate of that one, to be restored when it is rolled
   * back in turn. Only a row not restored yet.
   */
  repointSkipped(
    batchId: string,
    batchFileId: string,
    row: number,
    of: { readonly ofTransactionId: string; readonly ofBatchId: string },
  ): Promise<void>;
  /** The rows settled (written, or a duplicate of a transaction that stays); how many were marked now (a repeat marks none). */
  markRestored(
    batchId: string,
    rows: readonly { readonly batchFileId: string; readonly row: number }[],
    at: Date,
  ): Promise<number>;
  /** The rollback's step C: the restore job of the batch, when rows of later batches duplicated its transactions. */
  enqueueRestoreIfSkipped(ofBatchId: string): Promise<boolean>;
  /**
   * IMP-17 FR 3, FR 4: keeps each file's closing balance and the user's choice with the batch and queues the job
   * `import-sessions.statement-balance` for it (one per file), in this transaction.
   */
  recordStatements(batchId: string, actorId: string, statements: readonly StatementBalance[]): Promise<void>;
  /** IMP-17 FR 3: queues the give-back of each balance step of the batch the rolling person's rollback undoes. */
  enqueueStatementRollbacks(batchId: string, actorId: string): Promise<void>;
}
