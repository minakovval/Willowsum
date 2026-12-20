import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/** Erasure of a space's snapshot states and queue rows (NFR-12@PoC FR 3), in one transaction of the module's own role. */
export async function eraseHouseholdReports(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly states: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    const states = await q.query(`DELETE FROM snapshot_states WHERE household_id = $1`, [householdId]);
    const jobs = await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    return { states: states.rowCount ?? 0, jobs: jobs.rowCount ?? 0 };
  });
}
