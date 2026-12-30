import type { StoredApplication } from "./applications.ts";
import { BatchNotFoundError, BatchStateErrorFor, type Batch } from "./batches.ts";
import type { ApplyBatchesTx } from "./apply.ts";
import type { RollbackTx, StoredRollback } from "./rollback.ts";

/**
 * The wizard's step «Результат» (IMP-08@PoC FR 11, FR 12, AC7; plan row 138, the server part). Read only, any number of
 * times (the step is reopened by its address, FR 1): the stored result of the batch's apply — the counts of created,
 * replaced and skipped rows — and what is left to do after it, as the space is now: the card payments the apply
 * recorded as transfers, the proposals of transfers with a side of this batch (confirmed on the tab «Пари», FR 12) and
 * the batch's transactions without a category (the queue «До розбору»). Each count comes from the module that owns it,
 * through its public interface: transactions (the batch's transactions), categorization (which have a category),
 * transfer-matching (the proposals). Nothing of a row — no text, no amount — is in it.
 */

/** The batch's transactions read per page when the ones without a category are counted. */
export const RESULT_PAGE = 1_000;

export interface ResultPorts {
  /** Module transactions' `ImportBatchTransactions.page`, for the caller's space. */
  readonly transactions: (query: {
    readonly batchId: string;
    readonly limit: number;
    readonly after?: { readonly fileId: string; readonly row: number };
  }) => Promise<readonly { readonly transactionId: string; readonly fileId: string; readonly row: number }[]>;
  /** Module transactions' `ImportBatchTransactions.createdUndispatched`, for the caller's space. */
  readonly undispatched: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Module categorization's `TransactionCategorizing.queued`, for the caller's space. */
  readonly queued: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Module categorization's `TransactionCategories.categoriesOf`, for the caller's space: an absent id has none. */
  readonly categoriesOf: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** Module transfer-matching's `ImportBatchProposals.countFor`, for the caller's space. */
  readonly proposals: (batchId: string) => Promise<{ readonly count: number; readonly more: boolean }>;
  /** `ImportBatchProposals.joinedFor`; absent — «Очевидна пара» is not wired, undefined — off for the space. */
  readonly joined?: (batchId: string) => Promise<number | undefined>;
}

export interface BatchFollowUp {
  /**
   * FR 11 «N платежів на картку записано як переказ» (IMP-03 FR 15): the card payments from an own account of the space
   * the apply recorded as a transfer at once. Since #722 D the apply records them (BUD-01 FR 7), but this count is not
   * read yet (a later part, with IMP-03 FR 15): 0.
   */
  readonly cardPaymentTransfers: number;
  /** FR 11, AC7 «N пар переказів», «Пари · N»: the proposals with a side of this batch; `more` — the read was capped. */
  readonly transferProposals: { readonly count: number; readonly more: boolean };
  /** IMP-03@PoC FR 17: the pairs the system joined by itself after this batch's import («Очевидна пара»). */
  readonly joinedPairs?: number;
  /** FR 11, AC7 «N без категорії»: the batch's shown transactions, not split and no side of a transfer, without one. */
  readonly uncategorized: number;
  /**
   * IMP-08@main-flows FR 14: how many of `uncategorized` the automatic categorisation has not looked at yet (their event
   * is in the outbox or their job is queued or running). A job that is `done` or `dead` does not count.
   */
  readonly categorizing: number;
}

export interface BatchResult {
  readonly batch: Batch;
  readonly application: StoredApplication;
  /**
   * #674: the batch's rollback (IMP-16 FR 9: its mode, when, how many rolled back, kept, transfers, restored) — the
   * counts that are current for a rolled-back batch; null — the batch is not rolled back.
   */
  readonly rollback: StoredRollback | null;
}

/**
 * The batch, its finished apply and, for a rolled-back one, its rollback. Another space's batch (or none) —
 * `BatchNotFoundError`; a batch with no finished apply (never applied, or «in progress») — `BatchStateErrorFor`.
 */
export async function batchResult(
  tx: Pick<ApplyBatchesTx, "findBatch" | "application"> & Pick<RollbackTx, "rollbackOf">,
  batchId: string,
): Promise<BatchResult> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const application = await tx.application(batchId);
  if (!application || application.inProgress) throw new BatchStateErrorFor(batch.state);
  const rollback = batch.state === "rolled-back" ? await tx.rollbackOf(batchId) : null;
  return { batch, application, rollback };
}

/**
 * #673: only an applied batch has something left to do. A rolled-back one (IMP-04 FR 8, IMP-16) keeps the record of its
 * apply, but its follow-up is none (null in the route): the step «Результат» shows «відкочено».
 */
export const hasFollowUp = (batch: Pick<Batch, "state">): boolean => batch.state === "applied";

/** What is left to do after the apply, read from the modules that own it (bounded: pages of `RESULT_PAGE`). */
export async function followUpOf(ports: ResultPorts, batchId: string): Promise<BatchFollowUp> {
  let uncategorized = 0;
  let categorizing = 0;
  let after: { fileId: string; row: number } | undefined;
  for (;;) {
    const page = await ports.transactions({ batchId, limit: RESULT_PAGE, ...(after ? { after } : {}) });
    if (page.length === 0) break;
    const ids = page.map((t) => t.transactionId);
    // The order matters. Outbox, then jobs: the worker makes the job before it marks the event dispatched. Categories
    // last: a job that finished in between has committed its category by then.
    const undispatched = await ports.undispatched(ids);
    const queued = await ports.queued(ids);
    const categories = await ports.categoriesOf(ids);
    const without = ids.filter((id) => !categories.has(id));
    uncategorized += without.length;
    categorizing += without.filter((id) => undispatched.has(id) || queued.has(id)).length;
    if (page.length < RESULT_PAGE) break;
    const last = page.at(-1)!;
    after = { fileId: last.fileId, row: last.row };
  }
  const transferProposals = await ports.proposals(batchId);
  const joined = await ports.joined?.(batchId);
  const joinedPairs = joined === undefined ? {} : { joinedPairs: joined };
  return { cardPaymentTransfers: 0, transferProposals, uncategorized, categorizing, ...joinedPairs };
}
