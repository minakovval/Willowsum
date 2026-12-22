import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's receipts (NFR-12@PoC FR 3): the receipts, in one
 * transaction of the module's own role.
 */
export async function eraseHouseholdReceipts(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly receipts: number }> {
  return db.inHousehold(householdId, async (q) => {
    const deleted = await q.query(`DELETE FROM receipts WHERE household_id = $1`, [householdId]);
    return { receipts: deleted.rowCount ?? 0 };
  });
}
