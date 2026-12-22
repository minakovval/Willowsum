import type { ModuleDatabase } from "../db/module-db.ts";

/**
 * Puts a space's dead jobs of one name back in the module's queue (ARC-04 FR 4; ADR-0015): a hand-off the worker gave
 * up on after 8 attempts is tried again from its first attempt, with an «error» event each time it is dead-lettered,
 * until it is done. Only for jobs whose every step is idempotent. Returns how many went back.
 */
export async function requeueDeadJobs(
  db: ModuleDatabase,
  householdId: string,
  name: string,
): Promise<number> {
  return db.inHousehold(householdId, async (q) => {
    const requeued = await q.query(
      `UPDATE jobs SET state = 'queued', attempts = 0, run_after = now(), finished_at = NULL,
              lease_owner = NULL, lease_until = NULL
        WHERE household_id = $1 AND name = $2 AND state = 'dead'`,
      [q.householdId, name],
    );
    return requeued.rowCount ?? 0;
  });
}

/**
 * A space's jobs of one name made before `before` and still not done (queued, running or dead): a hand-off that has
 * not reached the journal (ARC-11@accounts FR 23). Reads only; a count, never a payload.
 */
export async function countUnfinishedJobs(
  db: ModuleDatabase,
  householdId: string,
  name: string,
  before: Date,
): Promise<number> {
  return db.inHousehold(householdId, async (q) => {
    const { rows } = await q.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM jobs
        WHERE household_id = $1 AND name = $2 AND state <> 'done' AND created_at < $3`,
      [q.householdId, name, before],
    );
    return rows[0]!.n;
  });
}
