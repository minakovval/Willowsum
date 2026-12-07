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

/** The daily recovery: the space's dead clear jobs go back in the queue (each run is idempotent). */
export function requeueDeadClearJobs(db: ModuleDatabase, householdId: string): Promise<number> {
  return requeueDeadJobs(db, householdId, CLEAR_SPACE_JOB.name);
}
