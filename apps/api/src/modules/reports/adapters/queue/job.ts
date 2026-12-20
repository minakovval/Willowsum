import { z } from "zod";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJob,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import { onDataChanged, runPass, type Recompute } from "../../application/index.ts";
import { SNAPSHOT_PASS_MS, planRefresh, type SnapshotKey, type SnapshotKind } from "../../domain/index.ts";
import { databaseSnapshotStore } from "../db/snapshot-store.ts";

/**
 * ARC-10@accounts FR 2: the pass over one space's stale snapshots, in the reports queue (migrations/0002_queue.sql).
 * It runs a pass after the first change of a stale period (the dedupe key says which), so a change waits one pass and
 * the recomputation gets the rest of the 5 minutes.
 */
export const REFRESH_JOB = defineJob({ name: "reports.refresh-snapshots", schema: z.strictObject({}) });

/**
 * A change arrived in a space: its snapshots of `kinds` become stale and the refresh job is enqueued, in the caller's
 * household transaction (the change and its mark commit or roll back together).
 */
export async function markSnapshotsStale(
  q: HouseholdQueryRunner,
  kinds: readonly SnapshotKind[],
  now: () => Date = () => new Date(),
): Promise<void> {
  const keys: SnapshotKey[] = kinds.map((kind) => ({ householdId: q.householdId, kind }));
  await onDataChanged(databaseSnapshotStore(q), keys, now);
  const plan = planRefresh(await databaseSnapshotStore(q).stale(q.householdId));
  if (plan !== null) await enqueueJob(q, REFRESH_JOB, plan.key, {}, { runAfter: plan.runAfter });
}

/**
 * The worker's reports queue (to be wired in src/wiring.ts with the calculators): one pass per job. What the pass
 * left stale (a failure, or a change that arrived while it ran) gets its next job one pass later, under a key of its
 * own, so the 5-minute deadline of the first missed change is still chased.
 */
export function reportsWorkerQueue(
  db: ModuleDatabase,
  recompute: Recompute,
  now: () => Date = () => new Date(),
): WorkerQueue {
  return {
    store: postgresJobStore(db),
    handlers: [
      defineJobHandler({
        job: REFRESH_JOB,
        run: async (job, q) => {
          const store = databaseSnapshotStore(q);
          await runPass(store, job.householdId, recompute, now);
          const left = await store.stale(job.householdId);
          if (left.length > 0)
            await enqueueJob(
              q,
              REFRESH_JOB,
              `pass:${now().getTime()}`,
              {},
              {
                runAfter: new Date(now().getTime() + SNAPSHOT_PASS_MS),
              },
            );
        },
      }),
    ],
  };
}
