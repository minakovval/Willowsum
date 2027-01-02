import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { enqueueRestore } from "../queue/job.ts";
import { statementsTx } from "./statements.ts";
import type {
  ApplicationResult,
  ApplicationTx,
  RollbackTx,
  SkippedRow,
  StoredApplication,
  StoredRollback,
} from "../../application/index.ts";
import type { PairingTx } from "../../application/pairing.ts";

interface Row {
  batch_id: string;
  result: ApplicationResult;
  applied_by: string;
  applied_at: Date;
  in_progress: boolean;
  from_state: "parsed" | "needs-review" | null;
  attempt_id: string | null;
  pairing_failed_at: Date | null;
}

const stored = (r: Row): StoredApplication => ({
  batchId: r.batch_id,
  result: r.result,
  appliedBy: r.applied_by,
  appliedAt: r.applied_at,
  inProgress: r.in_progress,
  fromState: r.from_state,
  // Started by the code before attempts were kept: the batch's id stands for its attempt.
  attemptId: r.attempt_id ?? r.batch_id,
  pairingFailedAt: r.pairing_failed_at,
});

const COLUMNS =
  "batch_id, result, applied_by, applied_at, in_progress, from_state, attempt_id, pairing_failed_at";
/** The row of this attempt (a row of the previous code: the batch's id). */
const OF_ATTEMPT = "coalesce(attempt_id, batch_id) = $3";

/** The stored results of applied batches and the same file of an applied batch (IMP-04@PoC FR 3, FR 7). */
export function applicationsTx(q: HouseholdQueryRunner): ApplicationTx &
  RollbackTx &
  Pick<PairingTx, "recordPairing"> & {
    find(batchId: string): Promise<StoredApplication | null>;
    /** IMP-01@PoC FR 9: the finished applies of the space's statement batches, newest first (the history of imports). */
    finishedApplications(
      limit: number,
      after?: { readonly appliedAt: Date; readonly batchId: string },
    ): Promise<StoredApplication[]>;
  } {
  const h = q.householdId;
  const find = async (batchId: string): Promise<StoredApplication | null> => {
    const { rows } = await q.query<Row>(
      `SELECT ${COLUMNS} FROM batch_applications WHERE household_id = $1 AND batch_id = $2`,
      [h, batchId],
    );
    return rows[0] ? stored(rows[0]) : null;
  };
  return {
    /**
     * FR 3 (#637 comment item 4): an applied batch (other than this file's own, not being deleted, its apply finished)
     * with an accepted file of the same content as this batch file, applied to the same account; the earliest applied.
     * Null — none, or the file has no hash (uploaded before it). The caller checks the account is the caller's.
     */
    async sameFileApplied(batchFileId, accountId) {
      const { rows } = await q.query<{ batch_id: string }>(
        `SELECT e.batch_id
           FROM batch_files f
           JOIN batch_files e ON e.household_id = f.household_id AND e.content_sha256 = f.content_sha256
                             AND e.batch_id <> f.batch_id
           JOIN file_checks c ON c.household_id = e.household_id AND c.batch_file_id = e.id AND c.account_id = $3
           JOIN batches b ON b.household_id = e.household_id AND b.id = e.batch_id
           JOIN batch_applications a ON a.household_id = b.household_id AND a.batch_id = b.id AND NOT a.in_progress
          WHERE f.household_id = $1 AND f.id = $2 AND b.state = 'applied' AND b.deleting_at IS NULL
            -- A file the person skipped («Пропустити») was not imported, whatever account it was read for.
            AND NOT EXISTS (SELECT 1 FROM decisions d
                             WHERE d.household_id = e.household_id AND d.batch_id = e.batch_id
                               AND d.slot = 'file-account:' || e.id::text || ':own'
                               AND d.decision ->> 'action' = 'skip')
          ORDER BY b.last_action_at, b.id
          LIMIT 1`,
        [h, batchFileId, accountId],
      );
      return rows[0]?.batch_id ?? null;
    },
    async sameFileIn(batchFileId, ofBatchId) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT e.id
           FROM batch_files f
           JOIN batch_files e ON e.household_id = f.household_id AND e.content_sha256 = f.content_sha256
          WHERE f.household_id = $1 AND f.id = $2 AND e.batch_id = $3
          ORDER BY e.id`,
        [h, batchFileId, ofBatchId],
      );
      return rows.map((r) => r.id);
    },
    /**
     * IMP-05@main-flows FR 12 (#2485): the other statement batches «застосовано» (not being deleted) that hold a choice
     * of a column, with its currency. No join with the stored result: the transactions of an apply interrupted after its
     * write are in the books already.
     */
    async filledBefore(batchId) {
      const { rows } = await q.query<{ batch_id: string; currency: string }>(
        `SELECT DISTINCT d.batch_id, d.decision ->> 'currency' AS currency
           FROM decisions d
           JOIN batches b ON b.household_id = d.household_id AND b.id = d.batch_id
          WHERE d.household_id = $1 AND d.batch_id <> $2 AND d.slot LIKE 'fill-amount:%'
            AND d.decision ->> 'column' IS NOT NULL AND d.decision ->> 'currency' IS NOT NULL
            AND b.kind = 'statement' AND b.state = 'applied' AND b.deleting_at IS NULL
          ORDER BY 1, 2`,
        [h, batchId],
      );
      return rows.map((r) => ({ batchId: r.batch_id, currency: r.currency }));
    },
    find,
    async finishedApplications(limit, after) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS.split(", ")
          .map((c) => `a.${c}`)
          .join(", ")}
           FROM batch_applications a
           JOIN batches b ON b.household_id = a.household_id AND b.id = a.batch_id
          WHERE a.household_id = $1 AND NOT a.in_progress AND b.kind = 'statement' AND b.deleting_at IS NULL
            AND ($2::timestamptz IS NULL OR (a.applied_at, a.batch_id) < ($2::timestamptz, $3::uuid))
          ORDER BY a.applied_at DESC, a.batch_id DESC LIMIT $4`,
        [h, after?.appliedAt ?? null, after?.batchId ?? null, limit],
      );
      return rows.map(stored);
    },
    application: find,
    async startApplication(a) {
      await q.query(
        `INSERT INTO batch_applications
           (household_id, batch_id, result, applied_by, applied_at, in_progress, from_state, attempt_id)
         VALUES ($1, $2, $3::jsonb, $4, $5, true, $6, $7)`,
        [h, a.batchId, JSON.stringify(a.result), a.appliedBy, a.appliedAt, a.fromState, a.attemptId],
      );
    },
    async saveProgress(batchId, attemptId, { done, rows }) {
      // `jsonb_set` keeps the other keys, so a stop asked meanwhile stays.
      const { rows: saved } = await q.query<{ stop: boolean }>(
        `UPDATE batch_applications
            SET result = jsonb_set(result, '{progress}', jsonb_build_object('done', $4::int, 'rows', $5::int))
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}
          RETURNING result ? 'stop' AS stop`,
        [h, batchId, attemptId, done, rows],
      );
      return saved[0]?.stop === true;
    },
    async askStop(batchId) {
      // The row lock of the update makes two requests at once one «asked».
      const { rows: set } = await q.query(
        `UPDATE batch_applications SET result = jsonb_set(result, '{stop}', 'true')
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND NOT result ? 'stop'
          RETURNING 1`,
        [h, batchId],
      );
      if (set.length > 0) return "asked";
      return (await find(batchId))?.inProgress ? "already" : "not-writing";
    },
    async stopAsked(batchId, attemptId) {
      const { rows } = await q.query<{ stop: boolean }>(
        `SELECT result ? 'stop' AS stop FROM batch_applications
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId],
      );
      return rows[0]?.stop === true;
    },
    async clearStop(batchId, attemptId) {
      await q.query(
        `UPDATE batch_applications SET result = result - 'stop'
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId],
      );
    },
    async saveInBalance(batchId, attemptId, rows) {
      await q.query(
        `UPDATE batch_applications SET result = jsonb_set(result, '{inBalance}', $4::jsonb)
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId, JSON.stringify(rows)],
      );
    },
    async saveFinish(batchId, attemptId, plan) {
      await q.query(
        `UPDATE batch_applications SET result = jsonb_set(result, '{finish}', $4::jsonb)
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId, JSON.stringify(plan)],
      );
    },
    async finishApplication(batchId, attemptId, result) {
      await q.query(
        `UPDATE batch_applications SET result = $4::jsonb, in_progress = false
          WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId, JSON.stringify(result)],
      );
    },
    async dropApplication(batchId, attemptId) {
      await q.query(
        `DELETE FROM batch_applications WHERE household_id = $1 AND batch_id = $2 AND in_progress AND ${OF_ATTEMPT}`,
        [h, batchId, attemptId],
      );
    },
    /** IMP-03 FR 16, AC12: the outcome of the pairing after the batch's finished apply. */
    async recordPairing(batchId, failedAt) {
      await q.query(
        `UPDATE batch_applications SET pairing_failed_at = $3
          WHERE household_id = $1 AND batch_id = $2 AND NOT in_progress`,
        [h, batchId, failedAt],
      );
    },
    /** IMP-16 FR 3, FR 9: the batch's rollback kept with its applied result; null — not rolled back. */
    async rollbackOf(batchId) {
      const { rows } = await q.query<{
        rolled_back_by: string;
        rolled_back_at: Date;
        rollback: Pick<StoredRollback, "mode" | "counts" | "kept">;
      }>(
        `SELECT rolled_back_by, rolled_back_at, rollback FROM batch_applications
          WHERE household_id = $1 AND batch_id = $2 AND rolled_back_at IS NOT NULL`,
        [h, batchId],
      );
      const r = rows[0];
      return r
        ? {
            rolledBackBy: r.rolled_back_by,
            rolledBackAt: r.rolled_back_at,
            mode: r.rollback.mode,
            counts: r.rollback.counts,
            kept: r.rollback.kept,
          }
        : null;
    },
    async recordRollback(batchId, rollback) {
      await q.query(
        `UPDATE batch_applications SET rolled_back_by = $3, rolled_back_at = $4, rollback = $5::jsonb
          WHERE household_id = $1 AND batch_id = $2 AND NOT in_progress AND rolled_back_at IS NULL`,
        [
          h,
          batchId,
          rollback.rolledBackBy,
          rollback.rolledBackAt,
          JSON.stringify({ mode: rollback.mode, counts: rollback.counts, kept: rollback.kept }),
        ],
      );
    },
    async replaceSkipped(batchId, batchFileId, rows, accountId) {
      await q.query(
        `DELETE FROM skipped_rows WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3
           AND ($4::uuid IS NULL OR account_id = $4::uuid)`,
        [h, batchId, batchFileId, accountId ?? null],
      );
      if (rows.length === 0) return;
      await q.query(
        `INSERT INTO skipped_rows (household_id, batch_id, batch_file_id, row_number, account_id, of_transaction_id, of_batch_id)
         SELECT $1, $2, $3, r.rn, r.account_id, r.of_transaction_id, r.of_batch_id
           FROM unnest($4::int[], $5::uuid[], $6::uuid[], $7::uuid[]) AS r(rn, account_id, of_transaction_id, of_batch_id)`,
        [
          h,
          batchId,
          batchFileId,
          rows.map((r) => r.row),
          rows.map((r) => r.accountId),
          rows.map((r) => r.ofTransactionId),
          rows.map((r) => r.ofBatchId),
        ],
      );
    },
    async dropSkipped(batchId) {
      await q.query(`DELETE FROM skipped_rows WHERE household_id = $1 AND batch_id = $2`, [h, batchId]);
    },
    async skippedOf(ofBatchId) {
      const { rows } = await q.query<{
        batch_id: string;
        batch_file_id: string;
        row_number: number;
        account_id: string;
        of_transaction_id: string | null;
        of_batch_id: string;
      }>(
        `SELECT batch_id, batch_file_id, row_number, account_id, of_transaction_id, of_batch_id FROM skipped_rows
          WHERE household_id = $1 AND of_batch_id = $2 AND restored_at IS NULL
            -- Issue 2357: a later batch cancelled or deleted since gets nothing back, so it holds no account or wallet.
            AND EXISTS (SELECT 1 FROM batches b WHERE b.household_id = skipped_rows.household_id
                  AND b.id = skipped_rows.batch_id AND b.state = 'applied' AND b.deleting_at IS NULL)
          ORDER BY batch_id, batch_file_id, row_number`,
        [h, ofBatchId],
      );
      return rows.map((r): SkippedRow & { batchId: string } => ({
        batchId: r.batch_id,
        batchFileId: r.batch_file_id,
        row: r.row_number,
        accountId: r.account_id,
        ofTransactionId: r.of_transaction_id,
        ofBatchId: r.of_batch_id,
      }));
    },
    async skippedCountOf(ofBatchId) {
      // Only the rows of batches that are still «застосовано»: a rolled-back or deleted batch gets nothing.
      const { rows } = await q.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM skipped_rows s
           JOIN batches b ON b.household_id = s.household_id AND b.id = s.batch_id
          WHERE s.household_id = $1 AND s.of_batch_id = $2 AND s.restored_at IS NULL
            AND b.state = 'applied' AND b.deleting_at IS NULL`,
        [h, ofBatchId],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async repointSkipped(batchId, batchFileId, row, of) {
      await q.query(
        `UPDATE skipped_rows SET of_transaction_id = $5, of_batch_id = $6
          WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3 AND row_number = $4 AND restored_at IS NULL`,
        [h, batchId, batchFileId, row, of.ofTransactionId, of.ofBatchId],
      );
    },
    async markRestored(batchId, rows, at) {
      if (rows.length === 0) return 0;
      const { rowCount } = await q.query(
        `UPDATE skipped_rows s SET restored_at = $3
           FROM unnest($4::uuid[], $5::int[]) AS r(batch_file_id, rn)
          WHERE s.household_id = $1 AND s.batch_id = $2 AND s.batch_file_id = r.batch_file_id
            AND s.row_number = r.rn AND s.restored_at IS NULL`,
        [h, batchId, at, rows.map((r) => r.batchFileId), rows.map((r) => r.row)],
      );
      return rowCount ?? 0;
    },
    recordStatements: (batchId, actorId, statements) =>
      statementsTx(q).recordStatements(batchId, actorId, statements),
    enqueueStatementRollbacks: (batchId, actorId) =>
      statementsTx(q).enqueueStatementRollbacks(batchId, actorId),
    async enqueueRestoreIfSkipped(ofBatchId) {
      const { rows } = await q.query(
        `SELECT 1 FROM skipped_rows WHERE household_id = $1 AND of_batch_id = $2 AND restored_at IS NULL LIMIT 1`,
        [h, ofBatchId],
      );
      if (rows.length === 0) return false;
      await enqueueRestore(q, { batchId: ofBatchId });
      return true;
    },
    async stuckApplications(before, limit) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM batch_applications
          WHERE household_id = $1 AND in_progress AND applied_at < $2 ORDER BY applied_at, batch_id LIMIT $3`,
        [h, before, limit],
      );
      return rows.map(stored);
    },
  };
}
export type ApplicationsTx = ReturnType<typeof applicationsTx>;
