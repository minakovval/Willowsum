import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's import batches (NFR-12@PoC FR 3): every batch with its files, checks, decisions, parses (the
 * sealed rows), stored applications and rollbacks, the rows skipped as duplicates (IMP-16 FR 7), the idempotency keys and
 * the queue rows (hand-off, parse, restore and statement-balance jobs), in one transaction of the module's own role. The originals in
 * file-storage are that module's.
 */
export async function eraseHouseholdImports(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly batches: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    // The tables that go with a batch (ON DELETE CASCADE) are removed by name first: the erasure never depends on a
    // constraint, and a table a later migration adds without one is still named here by the isolation suite's check.
    // One literal statement per table: no SQL text is built from a value (ws-sql-template-interpolation).
    for (const statement of [
      "DELETE FROM skipped_rows WHERE household_id = $1",
      "DELETE FROM statement_steps WHERE household_id = $1",
      "DELETE FROM opening_balance_steps WHERE household_id = $1",
      "DELETE FROM history_parses WHERE household_id = $1",
      "DELETE FROM file_parses WHERE household_id = $1",
      "DELETE FROM decisions WHERE household_id = $1",
      "DELETE FROM file_checks WHERE household_id = $1",
      "DELETE FROM batch_applications WHERE household_id = $1",
      "DELETE FROM batch_created_accounts WHERE household_id = $1",
      "DELETE FROM batch_added_wallets WHERE household_id = $1",
      "DELETE FROM batch_created_categories WHERE household_id = $1",
      "DELETE FROM batch_draft_steps WHERE household_id = $1",
      "DELETE FROM file_engine_answers WHERE household_id = $1",
      "DELETE FROM batch_format_uses WHERE household_id = $1",
      "DELETE FROM batch_files WHERE household_id = $1",
    ])
      await q.query(statement, [householdId]);
    const batches = await q.query(`DELETE FROM batches WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM idempotency_keys WHERE household_id = $1`, [householdId]);
    const jobs = await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    return { batches: batches.rowCount ?? 0, jobs: jobs.rowCount ?? 0 };
  });
}
