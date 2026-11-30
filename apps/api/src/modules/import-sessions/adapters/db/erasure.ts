import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's import batches (NFR-12@PoC FR 3): every batch with its files, checks, decisions, parses (the
 * sealed rows), stored applications and rollbacks, the rows skipped as duplicates (IMP-16 FR 7), the idempotency keys and
 * the queue rows (hand-off, parse and restore jobs), in one transaction of the module's own role. The originals in
 * file-storage are that module's.
 */
export async function eraseHouseholdImports(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly batches: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    // The tables that go with a batch (ON DELETE CASCADE) are removed by name first: the erasure never depends on a
    // constraint, and a table a later migration adds without one is still named here by the isolation suite's check.
    for (const table of [
      "skipped_rows",
      "history_parses",
      "file_parses",
      "decisions",
      "file_checks",
      "batch_applications",
      "batch_files",
    ])
      await q.query(`DELETE FROM ${table} WHERE household_id = $1`, [householdId]);
    const batches = await q.query(`DELETE FROM batches WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM idempotency_keys WHERE household_id = $1`, [householdId]);
    const jobs = await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    return { batches: batches.rowCount ?? 0, jobs: jobs.rowCount ?? 0 };
  });
}
