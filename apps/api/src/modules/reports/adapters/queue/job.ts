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
import { netWorthAccountsChanged } from "../../../accounts/index.ts";
import { categoriesChanged } from "../../../categorization/index.ts";
import { entryRecorded } from "../../../ledger/index.ts";
import { liabilityTermsChanged } from "../../../liabilities/index.ts";
import { transactionPairingChanged } from "../../../transactions/index.ts";
import { pairsChanged } from "../../../transfer-matching/index.ts";
import {
  onDataChanged,
  runPass,
  valueDate,
  type Recompute,
  type SnapshotSources,
} from "../../application/index.ts";
import {
  SNAPSHOT_PASS_MS,
  SNAPSHOT_RECOMPUTE_BUDGET_MS,
  planRefresh,
  type SnapshotKey,
  type SnapshotKind,
} from "../../domain/index.ts";
import { databaseSnapshotStore, ratedKinds } from "../db/snapshot-store.ts";

/**
 * ARC-10@accounts FR 2: the pass over one space's stale snapshots, in the reports queue (migrations/0002_queue.sql).
 * It runs a pass after the first change of a stale period (the dedupe key says which), so a change waits one pass and
 * the recomputation gets the rest of the 5 minutes.
 */
export const REFRESH_JOB = defineJob({ name: "reports.refresh-snapshots", schema: z.strictObject({}) });

/** Every snapshot kind: a change of the journal moves them all (net worth and its history; the «report» kind waits for RPT-01, capital-1). */
export const ALL_KINDS: readonly SnapshotKind[] = ["net-worth", "history"];

/** NFR-04: a batch of marks is one mark, so an import's hundreds of events cost a few. */
const MARK_BATCH = 50;

/**
 * «Проводку записано» of module ledger (`ledger.entry-recorded` v1), one job per event: the space's snapshots become
 * stale. Light; dead jobs go back daily (`createReportsRecovery`).
 */
export const ENTRY_RECORDED_JOB = defineJob({
  name: "reports.entry-recorded",
  schema: entryRecorded.schema,
  batch: MARK_BATCH,
});

/** «Рахунки net worth змінились» of module accounts (`accounts.net-worth-changed` v1): the same mark. */
export const ACCOUNTS_CHANGED_JOB = defineJob({
  name: "reports.accounts-changed",
  schema: netWorthAccountsChanged.schema,
  batch: MARK_BATCH,
});

/** «Категорії транзакцій змінились» (categorization): the accrued loan interest may have moved (#2212). */
export const CATEGORIES_CHANGED_JOB = defineJob({
  name: "reports.categories-changed",
  schema: categoriesChanged.schema,
  batch: MARK_BATCH,
});

/** «Пари повернень і холдів змінились» (transfer-matching): the proposed transfer pairs may have moved (#2212). */
export const PAIRS_CHANGED_JOB = defineJob({
  name: "reports.pairs-changed",
  schema: pairsChanged.schema,
  batch: MARK_BATCH,
});

/** A transaction's change that moves the proposed pairs and writes nothing to the journal (transactions, #2212). */
export const PAIRING_CHANGED_JOB = defineJob({
  name: "reports.pairing-changed",
  schema: transactionPairingChanged.schema,
  batch: MARK_BATCH,
});

/** The terms of a liability changed (liabilities): a loan's rate moves its accrued interest (#2212). */
export const TERMS_CHANGED_JOB = defineJob({
  name: "reports.terms-changed",
  schema: liabilityTermsChanged.schema,
  batch: MARK_BATCH,
});

/**
 * The space's day ended: the values computed for it are yesterday's (ARC-03 FR 7). Queued by the pass for the moment
 * «today» of the space passes the date it computed; one per date and moment.
 */
export const DAY_TURN_JOB = defineJob({
  name: "reports.day-turn",
  schema: z.strictObject({}),
  batch: MARK_BATCH,
});

/** The jobs that only mark the space's snapshots stale. */
const MARK_JOBS = [
  ENTRY_RECORDED_JOB,
  ACCOUNTS_CHANGED_JOB,
  CATEGORIES_CHANGED_JOB,
  PAIRS_CHANGED_JOB,
  PAIRING_CHANGED_JOB,
  TERMS_CHANGED_JOB,
  DAY_TURN_JOB,
] as const;

/** The worker routes the events of the modules a snapshot reads into the reports queue (src/wiring.ts). */
export const reportsSubscriptions: readonly EventSubscription[] = [
  { event: entryRecorded, consumer: "reports", job: ENTRY_RECORDED_JOB },
  { event: netWorthAccountsChanged, consumer: "reports", job: ACCOUNTS_CHANGED_JOB },
  { event: categoriesChanged, consumer: "reports", job: CATEGORIES_CHANGED_JOB },
  { event: pairsChanged, consumer: "reports", job: PAIRS_CHANGED_JOB },
  { event: transactionPairingChanged, consumer: "reports", job: PAIRING_CHANGED_JOB },
  { event: liabilityTermsChanged, consumer: "reports", job: TERMS_CHANGED_JOB },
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
  dayEnd?: SnapshotSources["dayEnd"],
): WorkerQueue {
  return {
    store: postgresJobStore(db, { jobRowFirst: (job) => job.name !== REFRESH_JOB.name }),
    handlers: [
      defineJobHandler({
        job: REFRESH_JOB,
        run: async (job, q) => {
          const store = databaseSnapshotStore(q);
          const dates: string[] = [];
          const dated: Recompute = async (key, signal) => {
            const value = await recompute(key, signal);
            const date = valueDate(value);
            if (date !== undefined) dates.push(date);
            return value;
          };
          // The pass computes with no row held, so the space's erasure does not wait for it. Before the first write the
          // job locks its own row: the erasure locks the rows of jobs, then snapshot_states, so both take them in one order.
          let locked = false;
          const save: typeof store.save = async (...args) => {
            if (!locked) {
              // A row already gone locks nothing: `complete` then rolls the whole pass back (LeaseLostError).
              await q.query(`SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 FOR UPDATE`, [
                job.householdId,
                job.id,
              ]);
              locked = true;
            }
            return store.save(...args);
          };
          const failed = await runPass({ ...store, save }, job.householdId, dated, now, budgetMs);
          // The earliest date computed: past its end at once (midnight passed during the pass) or when it ends.
          const [date] = dates.sort();
          if (date !== undefined && dayEnd !== undefined) {
            // The moment is in the key: the same date ends at another one after the space's time zone changed.
            const runAfter = await dayEnd(job.householdId, date);
            await enqueueJob(q, DAY_TURN_JOB, `day:${date}:${runAfter.getTime()}`, {}, { runAfter });
          }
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
      ...MARK_JOBS.map((job) =>
        defineJobHandler({
          job,
          run: (_job, q) => markSnapshotsStale(q, ALL_KINDS, now),
          runMany: (_jobs, q) => markSnapshotsStale(q, ALL_KINDS, now),
        }),
      ),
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
        for (const job of [REFRESH_JOB, ...MARK_JOBS])
          requeued += await requeueDeadJobs(db, householdId, job.name);
      return requeued;
    },
  };
}

/**
 * New exchange rates (fx-rates, VAL-05): the snapshots whose values use a rate become stale, space by space, each in
 * its own household transaction. `computedBefore` null — the update has just been stored; a moment — the daily catch-up
 * of an update whose mark was lost. Returns how many spaces were marked.
 */
export function createReportsRatesRefresh(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
  now: () => Date = () => new Date(),
): { run(computedBefore: Date | null): Promise<number> } {
  return {
    async run(computedBefore) {
      let marked = 0;
      for (const householdId of await households())
        await db.inHousehold(householdId, async (q) => {
          const kinds = await ratedKinds(q, computedBefore);
          if (kinds.length === 0) return;
          await markSnapshotsStale(q, kinds, now);
          marked += 1;
        });
      return marked;
    },
  };
}
