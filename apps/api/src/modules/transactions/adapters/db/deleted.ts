import type {
  HouseholdQueryRunner,
  ModuleDatabase,
  ModuleQueryRunner,
} from "../../../../platform/db/module-db.ts";
import type { DeletedCopy } from "../../application/index.ts";
import { enqueueEraseDeleted } from "../queue/job.ts";

/**
 * DS-03@PoC AC10 (migrations/0020_deleted_transactions.sql): the copy of a deleted transaction entered by hand, kept
 * for the toast's window so «Відмінити» puts the row back as it was. Only rows of the caller's space (the row policy
 * binds it; every statement filters by `household_id` too).
 */

/**
 * Keeps the row `id` (with the parts of its split and its «Не дубль» / «Не пара» / doubtful pairs) before it is deleted, and
 * enqueues the erasure of the copy at `restorableUntil`. A later deletion of the same transaction replaces the copy.
 */
export async function keepDeleted(
  q: ModuleQueryRunner,
  householdId: string,
  id: string,
  kept: { readonly deletedBy: string; readonly deletedAt: Date; readonly restorableUntil: Date },
): Promise<void> {
  const { rows } = await q.query<{ version: number }>(
    `INSERT INTO deleted_transactions (household_id, transaction_id, version, row_data, parts, duplicate_dismissals,
                                       transfer_dismissals, doubtful_pairs, deleted_by, deleted_at, restorable_until)
     SELECT t.household_id, t.id, t.version, to_jsonb(t),
            coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.position) FROM transaction_parts p
                       WHERE p.household_id = t.household_id AND p.transaction_id = t.id), '[]'),
            coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM duplicate_dismissals d
                       WHERE d.household_id = t.household_id AND t.id IN (d.first_id, d.second_id)), '[]'),
            coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM transfer_dismissals d
                       WHERE d.household_id = t.household_id AND t.id IN (d.outflow_id, d.inflow_id)), '[]'),
            coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM doubtful_pairs d
                       WHERE d.household_id = t.household_id AND t.id IN (d.first_id, d.second_id)), '[]'),
            $3, $4, $5
       FROM transactions t
      WHERE t.household_id = $1 AND t.id = $2
     ON CONFLICT (household_id, transaction_id) DO UPDATE
        SET version = EXCLUDED.version, row_data = EXCLUDED.row_data, parts = EXCLUDED.parts,
            duplicate_dismissals = EXCLUDED.duplicate_dismissals, transfer_dismissals = EXCLUDED.transfer_dismissals,
            doubtful_pairs = EXCLUDED.doubtful_pairs,
            deleted_by = EXCLUDED.deleted_by, deleted_at = EXCLUDED.deleted_at,
            restorable_until = EXCLUDED.restorable_until, shown_copies = EXCLUDED.shown_copies
     RETURNING version`,
    [householdId, id, kept.deletedBy, kept.deletedAt.toISOString(), kept.restorableUntil.toISOString()],
  );
  const version = rows[0]?.version;
  if (version === undefined) throw new Error("the transaction to keep is not there");
  await enqueueEraseDeleted(
    { ...q, householdId },
    { transactionId: id, version, restorableUntil: kept.restorableUntil },
  );
}

/** The kept copy of `id`, locked until the transaction ends (one «Відмінити» at a time); null — none. */
export async function lockDeleted(
  q: ModuleQueryRunner,
  householdId: string,
  id: string,
): Promise<DeletedCopy | null> {
  const { rows } = await q.query<{
    version: number;
    account_id: string;
    restorable_until: Date;
    shown_copies: { transactionId: string; version: number }[];
  }>(
    `SELECT version, row_data->>'account_id' AS account_id, restorable_until, shown_copies
       FROM deleted_transactions WHERE household_id = $1 AND transaction_id = $2 FOR UPDATE`,
    [householdId, id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    transactionId: id,
    version: row.version,
    accountId: row.account_id,
    restorableUntil: new Date(row.restorable_until).getTime(),
    shownCopies: row.shown_copies,
  };
}

/**
 * FIN-03 FR 35: the hidden copies the deletion of `id` showed again (their id and the version the show gave them), so
 * «Відмінити» hides them again and the balance is as before the deletion.
 */
export async function noteShownCopies(
  q: ModuleQueryRunner,
  householdId: string,
  id: string,
  shown: readonly { readonly transactionId: string; readonly version: number }[],
): Promise<void> {
  await q.query(
    `UPDATE deleted_transactions SET shown_copies = $3::jsonb WHERE household_id = $1 AND transaction_id = $2`,
    [householdId, id, JSON.stringify(shown)],
  );
}

/**
 * The columns «Відмінити» puts back: every column of `transactions` but the generated ones (those are derived again).
 * `RESTORE_ROW_SQL` names exactly these, in this order (test/ds03-transaction-restore.it.test.ts checks both against
 * the catalogue).
 */
export const RESTORED_COLUMNS = [
  "household_id",
  "id",
  "account_id",
  "subaccount_id",
  "amount",
  "currency",
  "occurred_on",
  "counterparty",
  "description",
  "status",
  "source",
  "version",
  "created_at",
  "updated_at",
  "hidden",
  "split_mode",
  "split_needs_review",
  "transfer_id",
  "merged_into",
  "note",
  "tag_ids",
  "review",
  "import_batch_id",
  "balance_after",
  "import_file_id",
  "import_row",
  "bank_description",
  "rolled_back_at",
  "one_off",
  "original_amount",
  "original_currency",
  "exchange_rate",
  "value_date",
  "bank_reference",
  "bank_fee",
  "bank_fee_currency",
  "one_sided",
  "one_sided_evidence",
  "bank_category",
  "mcc",
  "manual_fields",
  "bank_status",
  "merchant_source",
  "merchant_key",
  "sheet_fingerprint",
  "table_transfer",
  "bank_date",
  "superseded_by_bank",
  "edited_amount",
  "edited_date",
  "edited_currency",
  "bank_amount",
  "bank_currency",
  "operation_key",
  "merge_carried",
] as const;

/** The kept row back with the next version ($1 the space, $2 the transaction); one row or none. */
export const RESTORE_ROW_SQL = `INSERT INTO transactions (
  household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description,
  status, source, version, created_at, updated_at, hidden, split_mode, split_needs_review, transfer_id,
  merged_into, note, tag_ids, review, import_batch_id, balance_after, import_file_id, import_row,
  bank_description, rolled_back_at, one_off, original_amount, original_currency, exchange_rate, value_date,
  bank_reference, bank_fee, bank_fee_currency, one_sided, one_sided_evidence, bank_category, mcc, manual_fields,
  bank_status, merchant_source, merchant_key, sheet_fingerprint, table_transfer, bank_date,
  superseded_by_bank, edited_amount, edited_date, edited_currency, bank_amount, bank_currency,
  operation_key, merge_carried)
SELECT
  household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description,
  status, source, version, created_at, updated_at, hidden, split_mode, split_needs_review, transfer_id,
  merged_into, note, tag_ids, review, import_batch_id, balance_after, import_file_id, import_row,
  bank_description, rolled_back_at, one_off, original_amount, original_currency, exchange_rate, value_date,
  bank_reference, bank_fee, bank_fee_currency, one_sided, one_sided_evidence, bank_category, mcc, manual_fields,
  bank_status, merchant_source, merchant_key, sheet_fingerprint, table_transfer, bank_date,
  superseded_by_bank, edited_amount, edited_date, edited_currency, bank_amount, bank_currency,
  operation_key, merge_carried
  FROM (SELECT r.* FROM deleted_transactions d,
               jsonb_populate_record(NULL::transactions,
                 -- A copy kept before 0021_manual_fields.sql has no manual_fields: the column's default, not null. One kept
                 -- before 0023_merchant.sql has no merchant: stored as not determined, filled in on the next read of the queue. One
                 -- kept before 0026_table_transfer.sql has no table_transfer: not marked (the column's default). One
                 -- kept before 0029_bank_conflict.sql has no superseded_by_bank: false (the column's default).
                 jsonb_build_object('manual_fields', '[]'::jsonb, 'table_transfer', false,
                                    'superseded_by_bank', false) || d.row_data
                   || jsonb_build_object('version', d.version + 1, 'updated_at', now())) r
         WHERE d.household_id = $1 AND d.transaction_id = $2) r`;

/**
 * Puts the kept row `id` back with the next version (RESTORED_COLUMNS; generated ones are derived),
 * its parts, and the pairs whose other transaction is still there; the copy is gone. Call under `lockDeleted`.
 */
export async function restoreDeleted(q: ModuleQueryRunner, householdId: string, id: string): Promise<void> {
  // A static statement (no interpolation, SAST rule ws-sql-template-interpolation): the columns are RESTORED_COLUMNS,
  // every non-generated column of `transactions`; the guard test fails when a migration adds one and this list lags.
  const restored = await q.query(RESTORE_ROW_SQL, [householdId, id]);
  if (restored.rowCount !== 1) throw new Error("the kept transaction is not there");
  await q.query(
    `INSERT INTO transaction_parts
     SELECT r.* FROM deleted_transactions d, jsonb_populate_recordset(NULL::transaction_parts, d.parts) r
      WHERE d.household_id = $1 AND d.transaction_id = $2`,
    [householdId, id],
  );
  // A pair whose other transaction was deleted meanwhile is not put back (it is gone with that one).
  await q.query(
    `INSERT INTO duplicate_dismissals
     SELECT r.* FROM deleted_transactions d,
            jsonb_populate_recordset(NULL::duplicate_dismissals, d.duplicate_dismissals) r
      WHERE d.household_id = $1 AND d.transaction_id = $2 AND r.household_id = $1
        AND EXISTS (SELECT 1 FROM transactions t WHERE t.household_id = $1 AND t.id <> $2
                      AND t.id IN (r.first_id, r.second_id))
     ON CONFLICT DO NOTHING`,
    [householdId, id],
  );
  await q.query(
    `INSERT INTO transfer_dismissals
     SELECT r.* FROM deleted_transactions d,
            jsonb_populate_recordset(NULL::transfer_dismissals, d.transfer_dismissals) r
      WHERE d.household_id = $1 AND d.transaction_id = $2 AND r.household_id = $1
        AND EXISTS (SELECT 1 FROM transactions t WHERE t.household_id = $1 AND t.id <> $2
                      AND t.id IN (r.outflow_id, r.inflow_id))
     ON CONFLICT DO NOTHING`,
    [householdId, id],
  );
  // IMP-04@main-flows AC12 (#1706): the pairs an import stored, by the same rule — the other transaction still there.
  await q.query(
    `INSERT INTO doubtful_pairs
     SELECT r.* FROM deleted_transactions d,
            jsonb_populate_recordset(NULL::doubtful_pairs, d.doubtful_pairs) r
      WHERE d.household_id = $1 AND d.transaction_id = $2 AND r.household_id = $1
        AND EXISTS (SELECT 1 FROM transactions t WHERE t.household_id = $1 AND t.id <> $2
                      AND t.id IN (r.first_id, r.second_id))
     ON CONFLICT DO NOTHING`,
    [householdId, id],
  );
  await q.query(`DELETE FROM deleted_transactions WHERE household_id = $1 AND transaction_id = $2`, [
    householdId,
    id,
  ]);
}

/**
 * The job `transactions.erase-deleted`: erases the copy of this version only (a later deletion of the restored row
 * keeps its own copy and job). Idempotent: an erased or restored copy erases nothing. Returns how many were erased.
 */
export async function eraseDeletedCopy(
  q: HouseholdQueryRunner,
  copy: { readonly transactionId: string; readonly version: number },
): Promise<number> {
  const result = await q.query(
    `DELETE FROM deleted_transactions WHERE household_id = $1 AND transaction_id = $2 AND version = $3`,
    [q.householdId, copy.transactionId, copy.version],
  );
  return result.rowCount ?? 0;
}

/** The daily recovery: every copy of the space past its window (its job dead or not run). Idempotent. */
export async function eraseExpiredCopies(
  db: ModuleDatabase,
  householdId: string,
  now: Date,
): Promise<number> {
  return db.inHousehold(householdId, async (q) => {
    const result = await q.query(
      `DELETE FROM deleted_transactions WHERE household_id = $1 AND restorable_until <= $2`,
      [householdId, now.toISOString()],
    );
    return result.rowCount ?? 0;
  });
}
