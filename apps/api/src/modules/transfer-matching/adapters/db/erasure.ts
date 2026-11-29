import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/** Erasure of a space's confirmed refund pairs (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export async function eraseHouseholdTransferMatching(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly refundPairs: number }> {
  return db.inHousehold(householdId, async (q) => {
    const rows = await q.query(`DELETE FROM refund_pairs WHERE household_id = $1`, [householdId]);
    return { refundPairs: rows.rowCount ?? 0 };
  });
}
