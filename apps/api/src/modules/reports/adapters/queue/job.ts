import { z } from "zod";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJob,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  requeueDeadJobs,
  type EventSubscription,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import { entryRecorded } from "../../../ledger/index.ts";
import { onDataChanged, runPass, type Recompute } from "../../application/index.ts";
import {
  SNAPSHOT_PASS_MS,
  SNAPSHOT_RECOMPUTE_BUDGET_MS,
  planRefresh,
  type SnapshotKey,
  type SnapshotKind,
} from "../../domain/index.ts";
import { databaseSnapshotStore } from "../db/snapshot-store.ts";

/**
 * ARC-10@accounts FR 2: the pass over one space's stale snapshots, in the reports queue (migrations/0002_queue.sql).
 * It runs a pass after the first change of a stale period (the dedupe key says which), so a change waits one pass and
 * the recomputation gets the rest of the 5 minutes.
 */
export const REFRESH_JOB = defineJob({ name: "reports.refresh-snapshots", schema: z.strictObject({}) });

/** Every snapshot kind: a change of the journal moves them all (net worth and its history; the «report» kind waits for RPT-01, capital-1). */
export const ALL_KINDS: readonly SnapshotKind[] = ["net-worth", "history"];

/**
 * «Проводку записано» of module ledger (`ledger.entry-recorded` v1), one job per event: the space's snapshots become
 * stale. Light; dead jobs go back daily (`createReportsRecovery`).
 */
export const ENTRY_RECORDED_JOB = defineJob({ name: "reports.entry-recorded", schema: entryRecorded.schema });

/** The worker routes the ledger's event into the reports queue (src/wiring.ts). */
export const reportsSubscriptions: readonly EventSubscription[] = [
  { event: entryRecorded, consumer: "reports", job: ENTRY_RECORDED_JOB },
];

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
  budgetMs: number = SNAPSHOT_RECOMPUTE_BUDGET_MS,
): WorkerQueue {
  return {
    store: postgresJobStore(db),
    handlers: [
      defineJobHandler({
        job: REFRESH_JOB,
        run: async (job, q) => {
          const store = databaseSnapshotStore(q);
          const failed = await runPass(store, job.householdId, recompute, now, budgetMs);
          // Counts only: no space id, no kind of data.
          if (failed.length > 0)
            logEvent("reports.snapshot_recompute_failed", "warn", {
              "ws.module": "reports",
              "ws.job.name": REFRESH_JOB.name,
              "ws.outcome": "failure",
            });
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
      // The time of the mark is the time the event is handled, never the entry's own: a recomputation that began before
      // the mark read the journal before the entry was handed over, so the mark must come after its start to be seen.
      defineJobHandler({
        job: ENTRY_RECORDED_JOB,
        run: (_job, q) => markSnapshotsStale(q, ALL_KINDS, now),
      }),
    ],
  };
}

/**
 * The scheduler's daily recovery: the space's dead jobs (the refresh and the event marks, 8 attempts used) go back in
 * the queue, so a snapshot never stays stale without a job for good. Both are idempotent. Returns how many went back; the
 * caller signals a non-zero count (`reports.jobs_requeued`, the dead-letter event of the worker came first).
 */
export function createReportsRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households())
        for (const job of [REFRESH_JOB, ENTRY_RECORDED_JOB])
          requeued += await requeueDeadJobs(db, householdId, job.name);
      return requeued;
    },
  };
}
