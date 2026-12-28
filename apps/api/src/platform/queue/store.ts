import type { HouseholdQueryRunner, ModuleDatabase } from "../db/module-db.ts";
import { insertJob, insertJobs, type NewJob } from "./outbox.ts";

/**
 * The storage of one module's job queue and outbox (ARC-04 FR 1). The worker and the modules depend only on this
 * interface; `postgresJobStore` keeps both in the module's own PostgreSQL schema (no message broker). A managed
 * queue can replace it without changes in the modules: they keep calling `publishEvent`, `enqueueJob` and their
 * handlers.
 */
export interface ClaimedJob {
  readonly id: string;
  readonly householdId: string;
  readonly name: string;
  readonly key: string;
  readonly payload: unknown;
  /** This run's number, 1…MAX_ATTEMPTS. */
  readonly attempt: number;
  readonly heavy: boolean;
  readonly traceparent: string | null;
}

/** A job whose last attempt ended with its worker (the lease ran out): moved to the dead-letter queue on claim. */
export interface ExhaustedJob {
  readonly name: string;
  readonly attempts: number;
}

export interface PendingEvent {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly payload: unknown;
  readonly traceparent: string | null;
}

export interface ClaimRequest {
  /** The worker instance that takes the jobs (a random id per process). */
  readonly owner: string;
  /** Only jobs this worker has handlers for. */
  readonly names: readonly string[];
  /** Heavy jobs only, or light jobs only. */
  readonly heavy: boolean;
  readonly limit: number;
  readonly leaseMs: (name: string) => number;
  readonly maxAttempts: number;
  /**
   * ARC-04@accounts FR 5, heavy claims only: at most this many heavy jobs of the space run in this queue at a time,
   * counting the ones other worker instances hold (a live lease). Absent — no limit by space in the store.
   */
  readonly heavyPerSpace?: number;
}

export interface JobStore {
  readonly module: string;
  claim(
    householdId: string,
    request: ClaimRequest,
  ): Promise<{ claimed: ClaimedJob[]; exhausted: ExhaustedJob[] }>;
  /**
   * Runs `work` and marks the job done in the same household transaction. Throws LeaseLostError (and rolls back
   * the work) if the job is no longer this owner's.
   */
  complete(job: ClaimedJob, owner: string, work: (q: HouseholdQueryRunner) => Promise<void>): Promise<void>;
  /**
   * `complete` for a batch: in one household transaction takes up to `limit - 1` more jobs of the same name that are
   * queued, due, light and never tried, runs `work` over all of them (the claimed one first) and marks them done. Jobs
   * another transaction holds are skipped. Throws LeaseLostError (and rolls everything back) if the claimed job is no
   * longer this owner's. Optional: without it every job runs alone.
   */
  completeMany?(
    job: ClaimedJob,
    owner: string,
    limit: number,
    work: (jobs: readonly ClaimedJob[], q: HouseholdQueryRunner) => Promise<void>,
  ): Promise<void>;
  /** After a failed run: back to the queue after `delayMs`, or — at `maxAttempts` — to the dead-letter queue. */
  fail(
    job: ClaimedJob,
    owner: string,
    errorClass: string,
    delayMs: number,
    maxAttempts: number,
  ): Promise<"retry" | "dead" | "lost">;
  /**
   * A handler deferred the job (JobDeferred): back to the queue after `delayMs` with the attempt given back — unless the
   * job was created more than `maxWaitMs` ago: then nothing changes and the answer is «expired» (the worker fails it).
   */
  defer(
    job: ClaimedJob,
    owner: string,
    delayMs: number,
    maxWaitMs: number,
  ): Promise<"deferred" | "expired" | "lost">;
  /** The worker stops: the job goes back to the queue now, without using an attempt. */
  release(job: ClaimedJob, owner: string): Promise<void>;
  enqueue(householdId: string, job: NewJob): Promise<boolean>;
  /** `enqueue` of many jobs in one statement, in their order. Optional: without it `enqueue` is called for each. */
  enqueueMany?(householdId: string, jobs: readonly NewJob[]): Promise<void>;
  pendingEvents(householdId: string, limit: number): Promise<PendingEvent[]>;
  markDispatched(householdId: string, ids: readonly string[]): Promise<void>;
  /**
   * Read only: whether the space has an event not yet handed over, and a job `claim` could take now (due, or its lease
   * ran out). With it the worker's sweep over all spaces runs beside the passes (worker.ts).
   */
  pendingWork?(householdId: string): Promise<{ events: boolean; jobs: boolean }>;
  /**
   * Retention (retention.ts): deletes the space's events dispatched before `dispatchedBefore`, its jobs done before
   * `doneBefore` and its dead-lettered jobs ended before `deadBefore`. Queued and running jobs and events not yet
   * dispatched are never deleted. Returns how many rows went.
   */
  purge(householdId: string, cutoffs: PurgeCutoffs): Promise<{ events: number; jobs: number }>;
}

export interface PurgeCutoffs {
  readonly dispatchedBefore: Date;
  readonly doneBefore: Date;
  readonly deadBefore: Date;
}

export class LeaseLostError extends Error {
  constructor() {
    super("The job's lease passed to another worker");
    this.name = "LeaseLostError";
  }
}

/** The error class recorded for a job whose worker ended during its last attempt. */
export const LEASE_EXPIRED = "LeaseExpired";

interface JobRow {
  id: string;
  name: string;
  dedupe_key: string;
  payload: unknown;
  attempts: number;
  state: string;
  heavy: boolean;
  traceparent: string | null;
}

/**
 * `jobRowFirst`: the jobs that, running alone, lock their row before their work, as a batch does. For the modules whose
 * erasure locks the queue rows first (`adapters/db/erasure.ts`): otherwise the two take the row and the records in
 * opposite order. A job that computes long must not hold its row while it computes (the erasure would wait for it): it
 * is left out, and locks the row itself before it writes, if it writes in the job's transaction.
 */
export function postgresJobStore(
  db: ModuleDatabase,
  options: { readonly jobRowFirst?: (job: ClaimedJob) => boolean } = {},
): JobStore {
  return {
    module: db.module,

    claim: (householdId, request) =>
      db.inHousehold(householdId, async (q) => {
        let limit = request.limit;
        if (request.heavy && request.heavyPerSpace !== undefined) {
          // FR 5: the space's heavy jobs other workers run now (a live lease) count against its limit; the space's
          // lock (this transaction) keeps two workers from both seeing a free place and both taking one.
          await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('ws.jobs.heavy:' || $1::text, 0))`, [
            q.householdId,
          ]);
          const { rows: held } = await q.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM jobs
              WHERE household_id = $1 AND heavy AND state = 'running' AND lease_until > now()`,
            [q.householdId],
          );
          limit = Math.min(limit, request.heavyPerSpace - (held[0]?.n ?? 0));
          if (limit <= 0) return { claimed: [], exhausted: [] };
        }
        // Due jobs and jobs whose worker's lease ran out; SKIP LOCKED: two workers never take the same job. A job
        // that has already had its last attempt goes to the dead-letter queue instead of running a ninth time.
        const { rows } = await q.query<JobRow>(
          `WITH due AS (
             SELECT id FROM jobs
             WHERE household_id = $1 AND name = ANY($2::text[]) AND heavy = $3
               AND ((state = 'queued' AND run_after <= now()) OR (state = 'running' AND lease_until <= now()))
             ORDER BY run_after, created_at
             LIMIT $4
             FOR UPDATE SKIP LOCKED
           )
           UPDATE jobs j SET
             state = CASE WHEN j.attempts >= $5 THEN 'dead' ELSE 'running' END,
             attempts = CASE WHEN j.attempts >= $5 THEN j.attempts ELSE j.attempts + 1 END,
             lease_owner = CASE WHEN j.attempts >= $5 THEN NULL ELSE $6::uuid END,
             lease_until = NULL,
             finished_at = CASE WHEN j.attempts >= $5 THEN now() ELSE NULL END,
             last_error = CASE WHEN j.attempts >= $5 THEN '${LEASE_EXPIRED}' ELSE j.last_error END
           FROM due WHERE j.household_id = $1 AND j.id = due.id
           RETURNING j.id, j.name, j.dedupe_key, j.payload, j.attempts, j.state, j.heavy, j.traceparent`,
          [q.householdId, request.names, request.heavy, limit, request.maxAttempts, request.owner],
        );
        const claimed: ClaimedJob[] = [];
        const exhausted: ExhaustedJob[] = [];
        for (const row of rows) {
          if (row.state === "dead") {
            exhausted.push({ name: row.name, attempts: row.attempts });
            continue;
          }
          claimed.push({
            id: row.id,
            householdId: q.householdId,
            name: row.name,
            key: row.dedupe_key,
            payload: row.payload,
            attempt: row.attempts,
            heavy: row.heavy,
            traceparent: row.traceparent,
          });
        }
        // Each job's lease by its own length (an import holds its job longer than a light job).
        for (const job of claimed)
          await q.query(
            `UPDATE jobs SET lease_until = now() + make_interval(secs => $3::double precision / 1000)
             WHERE household_id = $1 AND id = $2`,
            [q.householdId, job.id, request.leaseMs(job.name)],
          );
        return { claimed, exhausted };
      }),

    complete: (job, owner, work) =>
      db.inHousehold(job.householdId, async (q) => {
        if (options.jobRowFirst?.(job)) {
          const own = await q.query(
            `SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3 FOR UPDATE`,
            [q.householdId, job.id, owner],
          );
          if (own.rowCount !== 1) throw new LeaseLostError();
        }
        await work(q);
        const done = await q.query(
          `UPDATE jobs SET state = 'done', finished_at = now(), lease_owner = NULL, lease_until = NULL
           WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3`,
          [q.householdId, job.id, owner],
        );
        if (done.rowCount !== 1) throw new LeaseLostError();
      }),

    completeMany: (job, owner, limit, work) =>
      db.inHousehold(job.householdId, async (q) => {
        // The claimed row first, before any other lock. A module's erasure also locks its queue rows first
        // (`adapters/db/erasure.ts`), so it waits for the whole batch or goes before it.
        const own = await q.query(
          `SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3 FOR UPDATE`,
          [q.householdId, job.id, owner],
        );
        if (own.rowCount !== 1) throw new LeaseLostError();
        const { rows } = await q.query<JobRow>(
          `SELECT id, name, dedupe_key, payload, attempts, state, heavy, traceparent FROM jobs
            WHERE household_id = $1 AND name = $2 AND state = 'queued' AND attempts = 0 AND NOT heavy
              AND run_after <= now()
            ORDER BY run_after, created_at
            LIMIT $3
            FOR UPDATE SKIP LOCKED`,
          [q.householdId, job.name, limit - 1],
        );
        const more: ClaimedJob[] = rows.map((row) => ({
          id: row.id,
          householdId: q.householdId,
          name: row.name,
          key: row.dedupe_key,
          payload: row.payload,
          attempt: 1,
          heavy: row.heavy,
          traceparent: row.traceparent,
        }));
        await work([job, ...more], q);
        // The claimed job must still be this owner's; the others are locked by this transaction since they were taken.
        const done = await q.query(
          `UPDATE jobs SET state = 'done', finished_at = now(), lease_owner = NULL, lease_until = NULL,
             attempts = CASE WHEN id = $2 THEN attempts ELSE attempts + 1 END
           WHERE household_id = $1
             AND ((id = $2 AND state = 'running' AND lease_owner = $3) OR (id = ANY($4::uuid[]) AND state = 'queued'))`,
          [q.householdId, job.id, owner, more.map((m) => m.id)],
        );
        if (done.rowCount !== more.length + 1) throw new LeaseLostError();
      }),

    fail: (job, owner, errorClass, delayMs, maxAttempts) =>
      db.inHousehold(job.householdId, async (q) => {
        const { rows } = await q.query<{ state: string }>(
          `UPDATE jobs SET
             state = CASE WHEN attempts >= $4 THEN 'dead' ELSE 'queued' END,
             run_after = now() + make_interval(secs => $5::double precision / 1000),
             finished_at = CASE WHEN attempts >= $4 THEN now() ELSE NULL END,
             lease_owner = NULL, lease_until = NULL, last_error = $6
           WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3
           RETURNING state`,
          [q.householdId, job.id, owner, maxAttempts, delayMs, errorClass.slice(0, 64)],
        );
        if (rows.length === 0) return "lost" as const;
        return rows[0]!.state === "dead" ? ("dead" as const) : ("retry" as const);
      }),

    defer: (job, owner, delayMs, maxWaitMs) =>
      db.inHousehold(job.householdId, async (q) => {
        const { rowCount } = await q.query(
          `UPDATE jobs SET state = 'queued', attempts = greatest(attempts - 1, 0),
             run_after = now() + make_interval(secs => $4::double precision / 1000),
             lease_owner = NULL, lease_until = NULL
           WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3
             AND created_at + make_interval(secs => $5::double precision / 1000) > now()`,
          [q.householdId, job.id, owner, delayMs, maxWaitMs],
        );
        if (rowCount === 1) return "deferred" as const;
        const { rowCount: held } = await q.query(
          `SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3`,
          [q.householdId, job.id, owner],
        );
        return held === 1 ? ("expired" as const) : ("lost" as const);
      }),

    release: (job, owner) =>
      db.inHousehold(job.householdId, async (q) => {
        await q.query(
          `UPDATE jobs SET state = 'queued', attempts = greatest(attempts - 1, 0), run_after = now(),
             lease_owner = NULL, lease_until = NULL
           WHERE household_id = $1 AND id = $2 AND state = 'running' AND lease_owner = $3`,
          [q.householdId, job.id, owner],
        );
      }),

    enqueue: (householdId, job) => db.inHousehold(householdId, (q) => insertJob(q, job)),

    enqueueMany: (householdId, jobs) => db.inHousehold(householdId, (q) => insertJobs(q, jobs)),

    pendingEvents: (householdId, limit) =>
      db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{
          id: string;
          event_name: string;
          event_version: number;
          payload: unknown;
          traceparent: string | null;
        }>(
          `SELECT id, event_name, event_version, payload, traceparent FROM outbox_events
           WHERE household_id = $1 AND dispatched_at IS NULL ORDER BY created_at, id LIMIT $2`,
          [q.householdId, limit],
        );
        return rows.map((r) => ({
          id: r.id,
          name: r.event_name,
          version: r.event_version,
          payload: r.payload,
          traceparent: r.traceparent,
        }));
      }),

    markDispatched: (householdId, ids) =>
      db.inHousehold(householdId, async (q) => {
        await q.query(
          `UPDATE outbox_events SET dispatched_at = now()
           WHERE household_id = $1 AND id = ANY($2::uuid[]) AND dispatched_at IS NULL`,
          [q.householdId, ids],
        );
      }),

    pendingWork: (householdId) =>
      db.inHousehold(householdId, async (q) => {
        // `state IN (…)` lets the planner use the partial index jobs_due.
        const { rows } = await q.query<{ events: boolean; jobs: boolean }>(
          `SELECT
             EXISTS (SELECT 1 FROM outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS events,
             EXISTS (SELECT 1 FROM jobs WHERE household_id = $1 AND state IN ('queued', 'running')
               AND ((state = 'queued' AND run_after <= now()) OR (state = 'running' AND lease_until <= now()))) AS jobs`,
          [q.householdId],
        );
        return { events: rows[0]!.events, jobs: rows[0]!.jobs };
      }),

    purge: (householdId, cutoffs) =>
      db.inHousehold(householdId, async (q) => {
        const events = await q.query(
          `DELETE FROM outbox_events WHERE household_id = $1 AND dispatched_at IS NOT NULL AND dispatched_at < $2`,
          [q.householdId, cutoffs.dispatchedBefore],
        );
        const jobs = await q.query(
          `DELETE FROM jobs WHERE household_id = $1 AND finished_at IS NOT NULL
             AND ((state = 'done' AND finished_at < $2) OR (state = 'dead' AND finished_at < $3))`,
          [q.householdId, cutoffs.doneBefore, cutoffs.deadBefore],
        );
        return { events: events.rowCount ?? 0, jobs: jobs.rowCount ?? 0 };
      }),
  };
}
