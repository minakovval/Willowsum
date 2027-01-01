import type { ImportRollbackInput, ImportRollbackResult, RollbackMode } from "../../transactions/index.ts";
import type { ApplyBatchesTx } from "./apply.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";
import {
  cleanupImport,
  type CleanupCounts,
  type CleanupPorts,
  type OpeningBalancesTx,
} from "./rollback-cleanup.ts";
import { CREATED_ACCOUNTS_MAX, type CreatedAccountsTx } from "./created-accounts.ts";
import { ADDED_WALLETS_MAX, type AddedWalletsTx } from "./added-wallets.ts";
import { CREATED_CATEGORIES_MAX, type CreatedCategoriesTx } from "./created-categories.ts";

/**
 * «Відкотити» an applied batch (IMP-04@PoC FR 8, FR 10, AC7, AC8, AC12, EC4; IMP-16@PoC FR 1–5, FR 9, AC1, AC2, AC4, AC5; IMP-16@import FR 1;
 * wave 2 row 44), in three steps like the apply:
 *
 * A. In this module's transaction with the batch locked: rolled back already — its stored result (FR 3: nothing new).
 *    Else the batch must be «застосовано» with its apply finished, and applied at most 30 days ago (FR 1; past that —
 *    `RollbackExpired`, unless module transactions has rolled it back already: a crash between B and C is finished).
 * B. Module transactions rolls the batch's transactions back in one of its transactions under the import and money
 *    locks of the batch's accounts (`ImportedTransactions.rollback`, once per batch by its own record).
 * B2. (IMP-16@main-flows FR 3, G4) What the import made besides the transactions: the balances it set go back, the accounts
 *    and categories it made go when nothing else lives on them (`cleanupImport`). Idempotent, run again by a retry and by
 *    the recovery.
 * C. The batch «відкочено» with the result in this module's transaction, and the audit entry (FR 9): who (the entry's
 *    actor), when, how many rolled back, kept and restored — and how many accounts and categories went or stayed.
 *
 * A crash after B leaves the batch «застосовано»: the next «Відкотити» (past the 30 days too) or the daily recovery
 * (`recoverStuckRollbacks`) finishes it with the mode, actor and time module transactions recorded (B changes nothing
 * twice).
 */

/**
 * IMP-16@import FR 1: a batch is rolled back within this many days after it was applied. The deadline is computed from the
 * apply's time, never stored: a batch applied before the period was lengthened gets the same 30 days.
 */
export const ROLLBACK_DAYS = 30;

/**
 * IMP-16@import FR 1: who cancels an import — the Owner or an Admin, or the batch's author while they may still import
 * (an Editor); never a scoped member.
 */
export function mayCancelImport(
  principal: { readonly userId: string; readonly role: string; readonly scoped: boolean },
  batch: { readonly createdBy: string },
): boolean {
  if (principal.scoped) return false;
  if (principal.role === "owner" || principal.role === "admin") return true;
  return principal.role === "editor" && batch.createdBy === principal.userId;
}

/** FR 1, AC4: the last moment the batch can be rolled back. */
export function rollbackUntil(appliedAt: Date): Date {
  return new Date(appliedAt.getTime() + ROLLBACK_DAYS * 24 * 60 * 60 * 1000);
}

/** AC8: «Строк відкату минув» — nothing changed. */
export class RollbackExpired extends Error {
  constructor() {
    super("The time to roll back the batch has passed");
    this.name = "RollbackExpired";
  }
}

/** The rollback as this module keeps it with the batch's applied result. */
export interface StoredRollback {
  readonly rolledBackBy: string;
  readonly rolledBackAt: Date;
  readonly mode: RollbackMode;
  readonly counts: Readonly<Record<string, number>>;
  /** The transactions kept (changed by the person, or sides of a transfer), at most 200. */
  readonly kept: readonly string[];
}

export type RollbackTxFull = RollbackTx &
  CreatedAccountsTx &
  AddedWalletsTx &
  CreatedCategoriesTx &
  OpeningBalancesTx;

export interface RollbackTx {
  rollbackOf(batchId: string): Promise<StoredRollback | null>;
  recordRollback(batchId: string, rollback: StoredRollback): Promise<void>;
}

export interface RollbackPorts {
  /** This module's transaction bound to the caller's space. */
  readonly run: <T>(work: (tx: ApplyBatchesTx & RollbackTxFull) => Promise<T>) => Promise<T>;
  /** Module transactions' `ImportedTransactions.rollback`. */
  readonly rollback: (input: ImportRollbackInput) => Promise<ImportRollbackResult>;
  /** Module transactions' `ImportedTransactions.rolledBack`. */
  readonly rolledBack: (batchId: string) => Promise<TransactionsRollback | null>;
  /**
   * Step B2: the other modules' steps for the accounts, balances and categories of the batch (bound to the space).
   * Absent — nothing is cleaned (a wiring without them; the routes always pass it).
   */
  readonly cleanup?: (actorId: string) => CleanupPorts;
}

/**
 * Step B2: reads what the batch made and set, and has it cleaned (`cleanupImport`); the counts go into the rollback's.
 * Nothing is written by this module here, so it is run again by any retry. `actorId` is the person who cancels.
 */
export async function cleanBatch(
  ports: Pick<RollbackPorts, "run" | "cleanup">,
  batchId: string,
  actorId: string,
): Promise<CleanupCounts> {
  // Issue #2687: a balance still to be set is not set after this; one being set now is waited for, then given back.
  await ports.run((tx) => tx.cancelOpeningSteps(batchId));
  if (!ports.cleanup) return {};
  const cleanup = ports.cleanup(actorId);
  const data = await ports.run(async (tx) => ({
    accounts: await tx.createdAccounts(batchId, CREATED_ACCOUNTS_MAX),
    wallets: await tx.addedWallets(batchId, ADDED_WALLETS_MAX),
    restoring: [...new Set((await tx.skippedOf(batchId)).map((r) => r.accountId.toLowerCase()))],
    categories: await tx.createdCategories(batchId, CREATED_CATEGORIES_MAX),
    openings: await tx.openingsBefore(batchId),
  }));
  return cleanupImport(cleanup, data);
}

/** The rollback as module transactions recorded it: its first request's mode, actor and time. */
export type TransactionsRollback = Omit<ImportRollbackResult, "first">;

export interface RolledBack {
  readonly rollback: StoredRollback;
  /** False — the batch was rolled back before: nothing changed now. */
  readonly first: boolean;
}

export async function rollbackBatch(
  deps: BatchesDeps,
  ports: RollbackPorts,
  actorId: string,
  batchId: string,
  mode: RollbackMode,
): Promise<Handed<RolledBack>> {
  // A: the checks; nothing written.
  const checked = await ports.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    const stored = await tx.rollbackOf(batchId);
    if (batch.state === "rolled-back" && stored) return { done: stored } as const;
    const application = await tx.application(batchId);
    if (batch.state !== "applied" || !application || application.inProgress)
      throw new BatchStateErrorFor(batch.state);
    const accountIds = [
      ...new Set((await tx.reviews(batchId)).flatMap((r) => (r.accountId === null ? [] : [r.accountId]))),
    ];
    return { expired: deps.now() > rollbackUntil(application.appliedAt), accountIds } as const;
  });
  if ("done" in checked) return { result: { rollback: checked.done, first: false }, handOffs: [] };

  // B: module transactions rolls the transactions back (once per batch).
  let result: TransactionsRollback;
  if (checked.expired) {
    // Past 30 days only a rollback module transactions has done already is finished here (a crash before C).
    const done = await ports.rolledBack(batchId);
    if (!done) throw new RollbackExpired();
    result = done;
  } else {
    result = await ports.rollback({ batchId, actorId, accountIds: checked.accountIds, mode });
  }

  // B2: the accounts, balances and categories of the batch (once more on a retry: idempotent).
  const cleaned = await cleanBatch(ports, batchId, actorId);

  // C: the batch «відкочено», the result kept with it, the audit entry (FR 9) — once.
  return finishRollback(deps, ports.run, batchId, result, cleaned);
}

/**
 * Step C: the batch «відкочено» with the rollback module transactions recorded — its mode, actor and time, never a
 * later request's (FR 3, FR 9) — and the audit entry, once. Also the recovery's finish of a request that ended after B.
 */
export async function finishRollback(
  deps: BatchesDeps,
  run: RollbackPorts["run"],
  batchId: string,
  result: TransactionsRollback,
  cleaned: CleanupCounts = {},
): Promise<Handed<RolledBack>> {
  return run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    const stored = await tx.rollbackOf(batchId);
    if (batch.state === "rolled-back" && stored)
      return { result: { rollback: stored, first: false }, handOffs: [] };
    if (batch.state !== "applied") throw new BatchStateErrorFor(batch.state);
    const rollback: StoredRollback = {
      rolledBackBy: result.rolledBackBy,
      rolledBackAt: result.rolledBackAt,
      mode: result.mode,
      counts: { ...result.counts, ...cleaned },
      kept: [...result.kept],
    };
    await tx.recordRollback(batchId, rollback);
    await tx.updateBatch(batchId, "rolled-back", deps.now());
    // IMP-16 FR 7: rows later batches skipped as duplicates of this batch's transactions are written by a job queued
    // here, in the transaction that makes the batch «відкочено» (restore.ts).
    await tx.enqueueRestoreIfSkipped(batchId);
    // IMP-17 FR 3: the adjustment the batch's balance step made goes back, by a job queued in this same transaction.
    await tx.enqueueStatementRollbacks(batchId, result.rolledBackBy);
    const changes = [
      { field: "state", before: "applied", after: "rolled-back" },
      { field: "rollback.mode", before: null, after: result.mode },
      ...Object.entries(rollback.counts).map(([name, n]) => ({
        field: `rollback.${name}`,
        before: null,
        after: String(n),
      })),
    ];
    // An audit hand-off carries at most 4 changes (its job's schema): the rollback is a few entries in a row.
    const handOffs: BatchHandOff[] = [];
    for (let i = 0; i < changes.length; i += 4) {
      const handOff: BatchHandOff = {
        entityId: batchId,
        actorAccountId: result.rolledBackBy,
        action: "update",
        changeId: deps.newId(),
        changes: changes.slice(i, i + 4),
      };
      await tx.enqueueHandOff(handOff);
      handOffs.push(handOff);
    }
    return { result: { rollback, first: true }, handOffs };
  });
}

/** A rollback's request that ended after B this long ago is finished by the daily recovery. */
export const ROLLBACK_STUCK_AFTER_MS = 15 * 60 * 1000;
/** The recovery looks at the rollbacks module transactions recorded this far back (by the time of the rollback, not of the apply). */
export const ROLLBACK_RECOVERY_DAYS = 14;

/**
 * The daily recovery's part for the rollback: a batch module transactions rolled back (B) whose request ended before
 * C — still «застосовано», no audit entry — is finished with the recorded result, so the batch's state and the money
 * agree. A batch finished already changes nothing. `release` (IMP-16 FR 6): module transactions' `releasePairs` for the
 * batch — a rollback whose request ended before the refund and hold pairs of its rolled-back transactions were taken apart
 * gets them taken apart first; one that fails is not finished (counted as failed, tried again the next day).
 */
export async function recoverStuckRollbacks(
  deps: BatchesDeps,
  run: RollbackPorts["run"],
  rolledBackSince: (
    since: Date,
    before: Date,
  ) => Promise<readonly (TransactionsRollback & { batchId: string })[]>,
  release?: (batchId: string, actorId: string) => Promise<void>,
  cleanup?: (actorId: string) => CleanupPorts,
): Promise<Handed<{ readonly finished: number; readonly failed: number }>> {
  const now = deps.now().getTime();
  const done = await rolledBackSince(
    new Date(now - ROLLBACK_RECOVERY_DAYS * 24 * 60 * 60 * 1000),
    new Date(now - ROLLBACK_STUCK_AFTER_MS),
  );
  const handOffs: BatchHandOff[] = [];
  let finished = 0;
  let failed = 0;
  for (const r of done) {
    if (release) {
      try {
        await release(r.batchId, r.rolledBackBy);
      } catch {
        failed += 1;
        continue;
      }
    }
    // B2 for a request that ended before it (or after it: idempotent); a failure leaves the batch for the next day.
    let cleaned: CleanupCounts;
    try {
      cleaned = await cleanBatch({ run, ...(cleanup ? { cleanup } : {}) }, r.batchId, r.rolledBackBy);
    } catch {
      failed += 1;
      continue;
    }
    const out = await finishRollback(deps, run, r.batchId, r, cleaned).catch((e: unknown) =>
      e instanceof BatchNotFoundError ? null : undefined,
    );
    if (out === undefined) failed += 1;
    else if (out?.result.first) {
      finished += 1;
      handOffs.push(...out.handOffs);
    }
  }
  return { result: { finished, failed }, handOffs };
}
