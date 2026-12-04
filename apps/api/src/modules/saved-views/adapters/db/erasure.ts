import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's saved views and list columns (NFR-12@PoC FR 3): every user's views, columns and the stored
 * responses of the create requests, in one transaction of the module's own role (the tables are not append-only).
 */
export async function eraseHouseholdSavedViews(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly views: number; readonly columns: number; readonly idempotencyKeys: number }> {
  return db.inHousehold(householdId, async (q) => {
    const count = async (sql: string) => (await q.query(sql, [householdId])).rowCount ?? 0;
    const views = await count(`DELETE FROM views WHERE household_id = $1`);
    const columns = await count(`DELETE FROM list_columns WHERE household_id = $1`);
    const idempotencyKeys = await count(`DELETE FROM idempotency_keys WHERE household_id = $1`);
    return { views, columns, idempotencyKeys };
  });
}
