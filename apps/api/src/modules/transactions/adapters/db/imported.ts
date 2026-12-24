import { merchantOf } from "./merchant.ts";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import {
  IMPORT_WAITERS_MAX,
  ROLLBACK_KEPT_LISTED,
  type ImportCounts,
  type ImportRollbackCounts,
  type RollbackMode,
  type ImportRollbackTx,
  type ImportWriteTx,
  type RollbackRow,
} from "../../application/index.ts";
import { importCandidates } from "./import-candidates.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import { transactionImportMerged } from "../../events.ts";
import { storedRow, STORED_COLUMNS, transactionsTx, type StoredRowShape } from "./store.ts";
import { keepsOneOff } from "../../domain/index.ts";

/**
 * How long an apply waits for the import lock of an account another apply holds (application/imported.ts step 1): a
 * batch of 50 files of 20 000 rows takes a while; a waiter past this gives up (55P03, 500: try again), nothing written.
 */
export const IMPORT_LOCK_WAIT = "60s";

/** One waiter's place of the space (application/imported.ts step 0): tried without waiting, held to the end. */
const SLOT_LOCK = `SELECT pg_try_advisory_xact_lock(hashtextextended('transactions.import-slot:' || $1 || ':' || $2, 0)) AS ok`;

/** The write of an import batch in one transactions transaction (application/imported.ts). */
export function importWriteTx(q: HouseholdQueryRunner): ImportWriteTx {
  const tx = transactionsTx(q);
  return {
    async enterImport(householdId) {
      for (let slot = 0; slot < IMPORT_WAITERS_MAX; slot++) {
        const { rows } = await q.query<{ ok: boolean }>(SLOT_LOCK, [householdId, String(slot)]);
        if (rows[0]!.ok) return true;
      }
      return false;
    },
    async lockImport(householdId, accountIds) {
      const { rows } = await q.query<{ before: string }>(`SELECT current_setting('lock_timeout') AS before`);
      await q.query(`SELECT set_config('lock_timeout', $1, true)`, [IMPORT_LOCK_WAIT]);
      for (const id of accountIds)
        await q.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('transactions.import:' || $1 || ':' || $2, 0))`,
          [householdId, id],
        );
      await q.query(`SELECT set_config('lock_timeout', $1, true)`, [rows[0]!.before]);
    },
    lockFingerprints: (householdId) => tx.lockFingerprints(householdId),
    async fingerprintHolder(householdId, fingerprint) {
      const { rows } = await q.query<{ id: string; import_batch_id: string | null }>(
        `SELECT id, import_batch_id FROM transactions WHERE household_id = $1 AND sheet_fingerprint = $2
            AND rolled_back_at IS NULL ORDER BY id LIMIT 1`,
        [householdId, fingerprint],
      );
      return rows[0] ? { id: rows[0].id, batchId: rows[0].import_batch_id } : null;
    },
    async written(householdId, batchId) {
      const { rows } = await q.query<{ counts: ImportCounts }>(
        `SELECT counts FROM import_writes WHERE household_id = $1 AND import_batch_id = $2`,
        [householdId, batchId],
      );
      return rows[0]?.counts ?? null;
    },
    async rolledBack(householdId, batchId) {
      const { rows } = await q.query(
        `SELECT 1 FROM import_rollbacks WHERE household_id = $1 AND import_batch_id = $2`,
        [householdId, batchId],
      );
      return rows.length > 0;
    },
    async voided(householdId, batchId, attemptId) {
      const { rows } = await q.query(
        `SELECT 1 FROM import_voids WHERE household_id = $1 AND import_batch_id = $2 AND attempt_id = $3`,
        [householdId, batchId, attemptId],
      );
      return rows.length > 0;
    },
    async voidAttempt(householdId, batchId, attemptId, at) {
      await q.query(
        `INSERT INTO import_voids (household_id, import_batch_id, attempt_id, voided_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [householdId, batchId, attemptId, at],
      );
    },
    lockAccounts: (householdId, accountIds) => tx.lockAccounts(householdId, accountIds),
    lock: (householdId, id) => tx.lock(householdId, id),
    find: (householdId, id) => tx.find(householdId, id),
    async tryLock(householdId, id) {
      const { rows } = await q.query(
        `SELECT 1 FROM transactions WHERE household_id = $1 AND id = $2 FOR UPDATE SKIP LOCKED`,
        [householdId, id],
      );
      if (rows.length > 0) return tx.find(householdId, id);
      return (await tx.find(householdId, id)) === null ? null : "busy";
    },
    publishImportMerged: (householdId, merge) =>
      publishEvent({ ...q, householdId }, transactionImportMerged, merge).then(() => undefined),
    update: (householdId, row) => tx.update(householdId, row),
    duplicatesOf: (householdId, id) => tx.duplicatesOf(householdId, id),
    async insertDoubtful(householdId, pair) {
      const first = pair.newId < pair.otherId ? pair.newId : pair.otherId;
      const second = pair.newId < pair.otherId ? pair.otherId : pair.newId;
      // Only another shown transaction of the account that is no side of a merge or a rolled-back batch; the two rows are
      // read here, so the difference is exact decimals of the stored amounts.
      const { rowCount } = await q.query(
        `INSERT INTO doubtful_pairs (household_id, first_id, second_id, reason, amount_difference, import_batch_id)
         SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, CASE WHEN $4::text = 'amount' THEN s.amount - f.amount END, $7::uuid
           FROM transactions f
           JOIN transactions s ON s.household_id = f.household_id AND s.id = $3::uuid
          WHERE f.household_id = $1 AND f.id = $2::uuid
            AND f.account_id = $5::uuid AND s.account_id = $5::uuid AND f.currency = s.currency AND $6::uuid IN (f.id, s.id)
            AND EXISTS (SELECT 1 FROM transactions o
                         WHERE o.household_id = $1 AND o.id = $8::uuid AND NOT o.hidden AND o.merged_into IS NULL
                           AND o.rolled_back_at IS NULL)
         ON CONFLICT DO NOTHING`,
        [householdId, first, second, pair.reason, pair.accountId, pair.newId, pair.batchId, pair.otherId],
      );
      return (rowCount ?? 0) > 0;
    },
    async insertImported(householdId, t) {
      const { rows } = await q.query<{ id: string }>(
        `INSERT INTO transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                   counterparty, description, status, source, version, review, import_batch_id,
                                   import_file_id, import_row, bank_description, balance_after, note, tag_ids,
                                   one_off, original_amount, original_currency, exchange_rate, value_date,
                                   bank_reference, bank_fee, bank_fee_currency, bank_category, mcc, split_mode,
                                   split_needs_review, hidden, bank_status, manual_fields, sheet_fingerprint, table_transfer, bank_date,
                                   edited_amount, edited_currency, edited_date, bank_amount,
                                   bank_currency, operation_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::uuid[],
                 $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35::text[], $36, $37, $42, $38, $39, $40, $43, $44, $41)
         ON CONFLICT (household_id, import_batch_id, import_file_id, import_row) WHERE import_file_id IS NOT NULL
         DO NOTHING RETURNING id`,
        [
          householdId,
          t.id,
          t.accountId,
          t.subaccountId,
          t.amount.toDecimalString(),
          t.amount.currency,
          t.date,
          t.counterparty,
          t.description,
          t.status,
          t.source,
          t.version,
          t.review,
          t.importBatchId,
          t.importFileId,
          t.importRow,
          t.bankDescription,
          t.balanceAfter?.toDecimalString() ?? null,
          t.note,
          [...t.tagIds],
          keepsOneOff(t),
          // IMP-02 FR 4 (0014_bank_fields.sql).
          t.original?.toDecimalString() ?? null,
          t.original?.currency ?? null,
          t.rate,
          t.valueDate,
          t.reference,
          // IMP-02 FR 5 (0015_bank_fee.sql).
          t.bankFee?.toDecimalString() ?? null,
          t.bankFee?.currency ?? null,
          // BUD-01 FR 4 (0019_bank_category.sql).
          t.bankCategory,
          t.mcc,
          // BUD-12 EC 3: the split a posted row takes over from the pending one it replaces.
          t.split?.mode ?? null,
          t.split?.needsReview ?? false,
          // IMP-01 FR 16 (0022_bank_status.sql): the record of a reversal is written hidden.
          t.hidden,
          t.bankStatus ?? null,
          // NFR-05@import FR 7: what the person changed on the row it replaces or the manual one merged into it.
          [...(t.manualFields ?? [])],
          // NFR-05@main-flows FR 1 (0024_sheet_fingerprint.sql).
          t.sheetFingerprint,
          // IMP-03@main-flows FR 1–3 (0026_table_transfer.sql).
          t.tableTransfer,
          // FIN-03@accounts FR 44 (0029_bank_conflict.sql).
          t.edited?.amount?.toDecimalString() ?? null,
          t.edited?.amount?.currency ?? null,
          t.edited?.date ?? null,
          // IMP-18@import FR 4 (0030_operation_key.sql).
          t.operationKey,
          // IMP-05@main-flows FR 14: the file's date and amount, when a person typed over them.
          t.bankDate ?? t.date,
          (t.bankAmount ?? t.amount).toDecimalString(),
          (t.bankAmount ?? t.amount).currency,
        ],
      );
      // BUD-12 FR 14 (0023_merchant.sql): the merchant is determined at import, from the texts the row was written with.
      if (rows[0]) {
        const merchant = merchantOf(t.counterparty, t.bankDescription);
        await q.query(
          `UPDATE transactions SET merchant_key = $3, merchant_source = $4 WHERE household_id = $1 AND id = $2`,
          [householdId, t.id, merchant.key, merchant.source],
        );
      }
      if (rows[0] && t.split && t.split.parts.length > 0)
        await q.query(
          `INSERT INTO transaction_parts (household_id, transaction_id, position, category_id, month, amount, currency)
           SELECT $1, $2, p.position, p.category_id, p.month, p.amount, p.currency
             FROM unnest($3::smallint[], $4::uuid[], $5::date[], $6::numeric[], $7::text[])
                  AS p(position, category_id, month, amount, currency)`,
          [
            householdId,
            t.id,
            t.split.parts.map((_, i) => i),
            t.split.parts.map((p) => p.categoryId),
            t.split.parts.map((p) => p.month),
            t.split.parts.map((p) => p.amount.toDecimalString()),
            t.split.parts.map((p) => p.amount.currency),
          ],
        );
      return rows[0] ? tx.find(householdId, rows[0].id) : null;
    },
    async recordWrite(householdId, batchId, counts, actorId, at) {
      await q.query(
        `INSERT INTO import_writes (household_id, import_batch_id, counts, written_by, written_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [householdId, batchId, JSON.stringify(counts), actorId, at],
      );
    },
    enqueueHandOff: (householdId, handOff) => tx.enqueueHandOff(householdId, handOff),
    publishCreated: (householdId, id, fileCategoryId) => tx.publishCreated(householdId, id, fileCategoryId),
    candidates: { page: (householdId, query) => importCandidates(q, householdId, query) },
  };
}

interface RollbackRecordRow {
  import_batch_id: string;
  mode: RollbackMode;
  rolled_back_by: string;
  rolled_back_at: Date;
  counts: ImportRollbackCounts;
  kept: string[];
}

const ROLLBACK_RECORD = "import_batch_id, mode, rolled_back_by, rolled_back_at, counts, kept::text[] AS kept";

const rollbackRecord = (r: RollbackRecordRow) => ({
  batchId: r.import_batch_id,
  mode: r.mode,
  rolledBackBy: r.rolled_back_by,
  rolledBackAt: r.rolled_back_at,
  // Records written before IMP-16@main-flows FR 6 have no `pairs`.
  counts: { ...r.counts, pairs: r.counts.pairs ?? 0 },
  kept: r.kept,
});

/**
 * «Відкотити» a batch in one transactions transaction (application/rollback.ts): the waiter's place and the locks of the
 * apply's write, the batch's rows on the unique index of (batch, file, row), the rows merged into them on
 * `transactions_by_merged_into`, the record in `import_rollbacks`.
 */
/** The rows `ids` of the space in the order of their ids, locked (`lock`, the rollback's step 3) or not (its preview). */
async function rollbackRows(
  q: HouseholdQueryRunner,
  householdId: string,
  ids: readonly string[],
  lock: boolean,
): Promise<RollbackRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await q.query<StoredRowShape & { import_batch_id: string | null; rolled_back: boolean }>(
    `SELECT ${STORED_COLUMNS}, import_batch_id, rolled_back_at IS NOT NULL AS rolled_back FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[]) ORDER BY id${lock ? " FOR UPDATE" : ""}`,
    [householdId, [...ids]],
  );
  const out: RollbackRow[] = [];
  for (const r of rows)
    out.push({
      ...(await storedRow(q, householdId, r)),
      importBatchId: r.import_batch_id,
      rolledBack: r.rolled_back,
    });
  return out;
}

/** IMP-16 FR 6: the ids of the batch's rows rolled back (in the books no more), for module transfer-matching's pairs. */
export async function rolledBackBatchIds(
  q: HouseholdQueryRunner,
  householdId: string,
  batchId: string,
): Promise<string[]> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT id::text FROM transactions
      WHERE household_id = $1 AND import_batch_id = $2 AND rolled_back_at IS NOT NULL ORDER BY id`,
    [householdId, batchId],
  );
  return rows.map((r) => r.id);
}

/** IMP-16 FR 7: which of the transactions `ids` are rolled back (hidden by a rollback, `rolled_back_at` set). */
export async function rolledBackAmong(
  q: HouseholdQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<string[]> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT id::text FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[]) AND rolled_back_at IS NOT NULL`,
    [householdId, ids],
  );
  return rows.map((r) => r.id);
}

export function importRollbackTx(q: HouseholdQueryRunner): ImportRollbackTx {
  const write = importWriteTx(q);
  const tx = transactionsTx(q);
  return {
    enterImport: write.enterImport,
    lockImport: write.lockImport,
    lockAccounts: write.lockAccounts,
    update: (householdId, row) => tx.update(householdId, row),
    enqueueHandOff: (householdId, handOff) => tx.enqueueHandOff(householdId, handOff),
    async rolledBackBatch(householdId, batchId) {
      const { rows } = await q.query<RollbackRecordRow>(
        `SELECT ${ROLLBACK_RECORD} FROM import_rollbacks WHERE household_id = $1 AND import_batch_id = $2`,
        [householdId, batchId],
      );
      return rows[0] ? rollbackRecord(rows[0]) : null;
    },
    async rolledBackSince(householdId, since, before, limit) {
      const { rows } = await q.query<RollbackRecordRow>(
        `SELECT ${ROLLBACK_RECORD} FROM import_rollbacks
          WHERE household_id = $1 AND rolled_back_at >= $2 AND rolled_back_at < $3
          ORDER BY rolled_back_at, import_batch_id LIMIT $4`,
        [householdId, since, before, limit],
      );
      return rows.map(rollbackRecord);
    },
    async batchRows(householdId, batchId) {
      const { rows } = await q.query<{ id: string; account_id: string; merged_into: string | null }>(
        `SELECT id, account_id, merged_into FROM transactions
          WHERE household_id = $1 AND import_batch_id = $2 AND import_file_id IS NOT NULL`,
        [householdId, batchId],
      );
      return rows.map((r) => ({ id: r.id, accountId: r.account_id, mergedInto: r.merged_into }));
    },
    async mergedInto(householdId, ids) {
      if (ids.length === 0) return [];
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM transactions WHERE household_id = $1 AND merged_into = ANY($2::uuid[]) ORDER BY id`,
        [householdId, [...ids]],
      );
      return rows.map((r) => r.id);
    },
    async transferCounterparts(householdId, ids) {
      if (ids.length === 0) return [];
      const { rows } = await q.query<{ id: string }>(
        `SELECT DISTINCT CASE WHEN f.outflow_id = ANY($2::uuid[]) THEN f.inflow_id ELSE f.outflow_id END AS id
           FROM transfers f
          WHERE f.household_id = $1 AND (f.outflow_id = ANY($2::uuid[]) OR f.inflow_id = ANY($2::uuid[]))`,
        [householdId, [...ids]],
      );
      return rows.map((r) => r.id).filter((id) => !ids.includes(id));
    },
    removeTransfer: (householdId, transferId) => tx.removeTransfer(householdId, transferId),
    lockRows: (householdId, ids) => rollbackRows(q, householdId, ids, true),
    rollbackPreviewRows: (householdId, ids) => rollbackRows(q, householdId, ids, false),
    async markRolledBack(householdId, id, at) {
      await q.query(`UPDATE transactions SET rolled_back_at = $3 WHERE household_id = $1 AND id = $2`, [
        householdId,
        id,
        at,
      ]);
    },
    async recordRollback(householdId, batchId, result) {
      await q.query(
        `INSERT INTO import_rollbacks (household_id, import_batch_id, mode, counts, kept, rolled_back_by, rolled_back_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::uuid[], $6, $7)`,
        [
          householdId,
          batchId,
          result.mode,
          JSON.stringify(result.counts),
          result.kept.slice(0, ROLLBACK_KEPT_LISTED),
          result.rolledBackBy,
          result.rolledBackAt,
        ],
      );
    },
  };
}
