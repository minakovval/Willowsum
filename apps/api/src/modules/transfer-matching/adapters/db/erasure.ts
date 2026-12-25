import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/** Erasure of a space's confirmed refund and hold pairs and their «Не пара» (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export async function eraseHouseholdTransferMatching(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly refundPairs: number; readonly holdPairs: number; readonly pairDismissals: number }> {
  return db.inHousehold(householdId, async (q) => {
    const rows = await q.query(`DELETE FROM refund_pairs WHERE household_id = $1`, [householdId]);
    const holds = await q.query(`DELETE FROM hold_pairs WHERE household_id = $1`, [householdId]);
    const dismissals = await q.query(`DELETE FROM pair_dismissals WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM pair_unpairs WHERE household_id = $1`, [householdId]);
    return {
      refundPairs: rows.rowCount ?? 0,
      holdPairs: holds.rowCount ?? 0,
      pairDismissals: dismissals.rowCount ?? 0,
    };
  });
}
