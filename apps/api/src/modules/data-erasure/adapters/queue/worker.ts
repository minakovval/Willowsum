import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJobHandler,
  postgresJobStore,
  requeueDeadJobs,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import { CLEAR_SPACE_JOB } from "./job.ts";

/** What runs a request: the erasure with its roles logged in for the length of the run (wired in src/main.ts). */
export interface ClearDataRunner {
  run(requestId: string, timeZone: string | null): Promise<void>;
}

/**
 * The worker's data-erasure queue (src/wiring.ts). Without a runner (a worker with no erasure login) no job is taken
 * and the request waits in the queue.
 */
export function dataErasureWorkerQueue(db: ModuleDatabase, runner?: ClearDataRunner): WorkerQueue {
  return {
    store: postgresJobStore(db),
    handlers: runner
      ? [
          defineJobHandler({
            job: CLEAR_SPACE_JOB,
            run: (job) => runner.run(job.payload.requestId, job.payload.timeZone),
          }),
        ]
      : [],
  };
}

/**
 * ACC-07 UI: when the run of a request is dead (retries exhausted), the time it died; null while it is queued, running
 * or done. Keyed by the request, so another job of the space is never read.
 */
export function deadClearJobAt(
  db: ModuleDatabase,
  householdId: string,
  requestId: string,
): Promise<string | null> {
  return db.inHousehold(householdId, async (q) => {
    const { rows } = await q.query<{ at: Date | null }>(
      `SELECT finished_at AS at FROM jobs
        WHERE household_id = $1 AND name = $2 AND dedupe_key = $3 AND state = 'dead' LIMIT 1`,
      [q.householdId, CLEAR_SPACE_JOB.name, requestId],
    );
    return rows[0] ? (rows[0].at ?? new Date(0)).toISOString() : null;
  });
}

/** ACC-07 UI «Повторити»: only the dead run of this request goes back in the queue (attempts from the start). */
export function requeueDeadClearJob(
  db: ModuleDatabase,
  householdId: string,
  requestId: string,
): Promise<number> {
  return db.inHousehold(householdId, async (q) => {
    const done = await q.query(
      `UPDATE jobs SET state = 'queued', attempts = 0, run_after = now(), finished_at = NULL,
              lease_owner = NULL, lease_until = NULL
        WHERE household_id = $1 AND name = $2 AND dedupe_key = $3 AND state = 'dead'`,
      [q.householdId, CLEAR_SPACE_JOB.name, requestId],
    );
    return done.rowCount ?? 0;
  });
}

/** The daily recovery: the space's dead clear jobs go back in the queue (each run is idempotent). */
export function requeueDeadClearJobs(db: ModuleDatabase, householdId: string): Promise<number> {
  return requeueDeadJobs(db, householdId, CLEAR_SPACE_JOB.name);
}
