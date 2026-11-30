import type { ImportedRowInput, ImportWriteInput } from "../../transactions/index.ts";
import type { SkippedRow } from "./applications.ts";
import { fileRows, importedRowInput, type ApplyBatchesTx } from "./apply.ts";
import type { BatchesDeps, BatchHandOff } from "./batches.ts";
import { parsePurpose, type SealedParse } from "./parse.ts";
import { readiness } from "./review.ts";
import type { RollbackTx } from "./rollback.ts";

/**
 * After a rollback, the rows a later batch skipped as duplicates are written (IMP-16@PoC FR 7, AC3; lead decision
 * 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md). A separate step, not the rollback's transaction: the
 * transactions and the journal are modules of their own (ADR-0002). The rollback's step C queues the job
 * `import-sessions.restore-skipped` with the batch id in the same transaction that makes the batch «відкочено»; a job that
 * fails is retried, and a dead one goes back daily (`import-sessions.hand-off-recovery`, #249). Between the rollback and
 * the job the balance lacks those rows for a short time.
 *
 * For each later batch that skipped rows as duplicates of this batch's transactions (`skipped_rows`, written by the
 * apply): only those whose original is rolled back now (a transaction kept with «Залишити змінені» stays the one
 * operation), only into a batch still «застосовано» (one rolled back or deleted meanwhile gets nothing). The row is read
 * again from the later batch's own sealed parse with the decisions it was applied with, and written by module
 * transactions as the batch's transaction under the import lock (`ImportedTransactions.restore`: each row once by its
 * key, so a repeat creates nothing). The audit entry of the later batch counts the rows written.
 */

/** The payload of the job: the batch rolled back (ids only, never a value of a file). */
export interface RestoreJob {
  readonly batchId: string;
}

export interface RestorePorts {
  /** Opens the parse's sealed rows (household `SpaceKeys.openBytes`). */
  readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
  /** Module transactions' `ImportedTransactions.rolledBackAmong`. */
  readonly rolledBackAmong: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Module transactions' `ImportedTransactions.restore`. */
  readonly restore: (
    input: Omit<ImportWriteInput, "attemptId" | "restore">,
    rows: readonly ImportedRowInput[],
  ) => Promise<{ readonly created: number }>;
}

/** The later batch's apply is not finished (or not written yet): the job fails and is tried again. */
export class RestoreNotReady extends Error {
  constructor() {
    super("The later batch is not applied yet");
    this.name = "RestoreNotReady";
  }
}

export async function restoreSkippedRows(
  deps: BatchesDeps,
  tx: ApplyBatchesTx & RollbackTx,
  ports: RestorePorts,
  job: RestoreJob,
): Promise<{ readonly restored: number }> {
  const rollback = await tx.rollbackOf(job.batchId);
  if (!rollback) return { restored: 0 };
  const skipped = await tx.skippedOf(job.batchId);
  if (skipped.length === 0) return { restored: 0 };
  const gone = await ports.rolledBackAmong([...new Set(skipped.map((s) => s.ofTransactionId))]);
  const due = skipped.filter((s) => gone.has(s.ofTransactionId.toLowerCase()));
  const byBatch = new Map<string, (SkippedRow & { batchId: string })[]>();
  for (const s of due) byBatch.set(s.batchId, [...(byBatch.get(s.batchId) ?? []), s]);
  let restored = 0;
  // In the order of the batches' ids: two jobs never lock two batches the other way round.
  for (const batchId of [...byBatch.keys()].sort()) {
    const rows = byBatch.get(batchId)!;
    const batch = await tx.lockBatch(batchId);
    // Rolled back, deleted or never applied: nothing to add to it.
    if (!batch || batch.state !== "applied") continue;
    const application = await tx.application(batchId);
    if (!application || application.inProgress) throw new RestoreNotReady();
    const reviews = await tx.reviews(batchId);
    const plans = readiness(reviews, await tx.decisions(batchId)).files;
    const parses = new Map((await tx.parses(batchId)).map((p) => [p.batchFileId, p]));
    const inputs: ImportedRowInput[] = [];
    for (const fileId of [...new Set(rows.map((r) => r.batchFileId))].sort()) {
      const review = reviews.find((r) => r.batchFileId === fileId);
      const plan = plans.find((p) => p.fileId === fileId);
      const parse = parses.get(fileId);
      if (!review || review.accountId === null || !plan || parse?.state !== "parsed" || !parse.rowsSealed)
        throw new RestoreNotReady();
      const plain = await ports.open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
      const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
      const written = fileRows(sealed.events.events, plan, review);
      const want = new Set(rows.filter((r) => r.batchFileId === fileId).map((r) => r.row));
      for (const r of written.rows)
        if (want.has(r.row)) inputs.push(importedRowInput(fileId, review.accountId, r));
    }
    const accountIds = [...new Set(reviews.flatMap((r) => (r.accountId === null ? [] : [r.accountId])))];
    const fileIds = reviews.map((r) => r.batchFileId);
    await ports.restore({ batchId, actorId: rollback.rolledBackBy, accountIds, fileIds }, inputs);
    const marked = await tx.markRestored(
      batchId,
      rows.map((r) => ({ batchFileId: r.batchFileId, row: r.row })),
      deps.now(),
    );
    if (marked > 0) {
      const handOff: BatchHandOff = {
        entityId: batchId,
        actorAccountId: rollback.rolledBackBy,
        action: "update",
        changeId: deps.newId(),
        changes: [{ field: "rows.restored", before: null, after: String(marked) }],
      };
      await tx.enqueueHandOff(handOff);
    }
    restored += marked;
  }
  return { restored };
}
