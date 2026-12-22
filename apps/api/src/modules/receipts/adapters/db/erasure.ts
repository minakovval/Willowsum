import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's receipts (NFR-12@PoC FR 3): the receipts, the stored responses of the create requests and the queue rows, in one
 * transaction of the module's own role.
 */
export async function eraseHouseholdReceipts(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly receipts: number; readonly idempotencyKeys: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    const count = async (sql: string) => (await q.query(sql, [householdId])).rowCount ?? 0;
    const receipts = await count(`DELETE FROM receipts WHERE household_id = $1`);
    const idempotencyKeys = await count(`DELETE FROM idempotency_keys WHERE household_id = $1`);
    const jobs = await count(`DELETE FROM jobs WHERE household_id = $1`);
    await count(`DELETE FROM outbox_events WHERE household_id = $1`);
    return { receipts, idempotencyKeys, jobs };
  });
}
