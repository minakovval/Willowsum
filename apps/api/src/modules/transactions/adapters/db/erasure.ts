import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's transactions (NFR-12@PoC FR 3): every transaction with the parts of its split, the space's tags, its transfer, its «Не дубль» and «Не пара» pairs, the write records of its import batches and their given-up attempts and rollbacks, the copies of deleted transactions kept for «Відмінити» (DS-03@PoC AC10), the stored responses of its create requests
 * and its queue rows (hand-off jobs, migrations/0003_queue.sql), in one transaction of the module's own role (the
 * tables are not append-only). Their journal entries go with the ledger's own erasure.
 */
export async function eraseHouseholdTransactions(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly transactions: number; readonly idempotencyKeys: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    await q.query(`DELETE FROM transaction_parts WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM transfers WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM duplicate_dismissals WHERE household_id = $1`, [householdId]);
    // IMP-04 FR 7 (G5 part 3): the pairs an import left to decide.
    await q.query(`DELETE FROM doubtful_pairs WHERE household_id = $1`, [householdId]);
    // IMP-03 FR 12: the space's «Не пара» pairs.
    await q.query(`DELETE FROM transfer_dismissals WHERE household_id = $1`, [householdId]);
    // IMP-03 FR 26: the pairs a person took apart.
    await q.query(`DELETE FROM transfer_unpairs WHERE household_id = $1`, [householdId]);
    // IMP-03 FR 33: the operations the system joins no pair with.
    await q.query(`DELETE FROM auto_join_blocks WHERE household_id = $1`, [householdId]);
    // IMP-01 FR 11: the write records of the space's import batches (counts only).
    await q.query(`DELETE FROM import_writes WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM import_voids WHERE household_id = $1`, [householdId]);
    // IMP-16 FR 3: the rollback records of the space's import batches (counts and kept ids only).
    await q.query(`DELETE FROM import_rollbacks WHERE household_id = $1`, [householdId]);
    // DS-03@PoC AC10: the copies of deleted transactions kept for «Відмінити».
    await q.query(`DELETE FROM deleted_transactions WHERE household_id = $1`, [householdId]);
    const transactions = await q.query(`DELETE FROM transactions WHERE household_id = $1`, [householdId]);
    // BUD-13 FR 2: the space's tags (the transactions carried them by id).
    await q.query(`DELETE FROM tags WHERE household_id = $1`, [householdId]);
    const keys = await q.query(`DELETE FROM idempotency_keys WHERE household_id = $1`, [householdId]);
    const jobs = await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    return {
      transactions: transactions.rowCount ?? 0,
      idempotencyKeys: keys.rowCount ?? 0,
      jobs: jobs.rowCount ?? 0,
    };
  });
}
