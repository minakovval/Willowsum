import { readFileSync } from "node:fs";
import type { z } from "zod";
import type { HouseholdQueryRunner } from "../db/module-db.ts";
import type { EventDefinition } from "../events/define.ts";
import { jobTraceCarrier } from "../telemetry/jobs.ts";
import { DEDUPE_KEY_MAX, type JobDefinition } from "./define.ts";
import { WAKE_CHANNEL } from "./wakeups.ts";

/** The migration every module that publishes events or runs jobs adds to its schema, verbatim (ARC-04). */
export const QUEUE_TABLES_SQL = readFileSync(new URL("./queue-tables.sql", import.meta.url), "utf8");

/** Tells the worker of the space when the caller's transaction commits (wakeups.ts); nothing is sent if it rolls back. */
async function wake(q: HouseholdQueryRunner): Promise<void> {
  await q.query(`SELECT pg_notify('${WAKE_CHANNEL}', $1)`, [q.householdId]);
}

/**
 * ARC-04 FR 2: publishes an event in the caller's own transaction (the module's `outbox_events` table). It is
 * dispatched only if that transaction commits; a rolled-back change publishes nothing. The payload is checked
 * by the event's schema. Returns the event id.
 */
export async function publishEvent<S extends z.ZodType>(
  q: HouseholdQueryRunner,
  event: EventDefinition<S>,
  payload: z.infer<S>,
): Promise<string> {
  const checked: unknown = event.schema.parse(payload);
  const { rows } = await q.query<{ id: string }>(
    `INSERT INTO outbox_events (household_id, event_name, event_version, payload, traceparent)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
    [
      q.householdId,
      event.name,
      event.version,
      JSON.stringify(checked),
      jobTraceCarrier()?.traceparent ?? null,
    ],
  );
  await wake(q);
  return rows[0]!.id;
}

/**
 * `publishEvent` of many events of one kind in one statement: one row each, a microsecond apart and ending now, so they
 * are dispatched in the given order.
 */
export async function publishEvents<S extends z.ZodType>(
  q: HouseholdQueryRunner,
  event: EventDefinition<S>,
  payloads: readonly z.infer<S>[],
): Promise<void> {
  if (payloads.length === 0) return;
  const checked = payloads.map((p): unknown => event.schema.parse(p));
  await q.query(
    `INSERT INTO outbox_events (household_id, event_name, event_version, payload, traceparent, created_at)
     SELECT $1::uuid, $2, $3, a.payload, $4, now() - ($6::int - a.n) * interval '1 microsecond'
       FROM jsonb_array_elements($5::jsonb) WITH ORDINALITY AS a(payload, n)
      ORDER BY a.n`,
    [
      q.householdId,
      event.name,
      event.version,
      jobTraceCarrier()?.traceparent ?? null,
      JSON.stringify(checked),
      checked.length,
    ],
  );
  await wake(q);
}

/**
 * ARC-04 FR 3: enqueues a job in the caller's own transaction (the module's `jobs` table). The same key for the
 * same job in the same household is one job: a second enqueue does nothing and returns false.
 */
export async function enqueueJob<S extends z.ZodType>(
  q: HouseholdQueryRunner,
  job: JobDefinition<S>,
  key: string,
  payload: z.infer<S>,
  /** Not before this time (the job's `run_after`); omitted — now. */
  options: { readonly runAfter?: Date } = {},
): Promise<boolean> {
  return insertJob(q, {
    name: job.name,
    key,
    payload: job.schema.parse(payload),
    heavy: job.heavy === true,
    traceparent: jobTraceCarrier()?.traceparent ?? null,
    ...(options.runAfter ? { runAfter: options.runAfter } : {}),
  });
}

export interface NewJob {
  readonly name: string;
  readonly key: string;
  readonly payload: unknown;
  readonly heavy: boolean;
  readonly traceparent: string | null;
  /** Not before this time; omitted — now. */
  readonly runAfter?: Date;
}

function checkKey(key: string): void {
  if (key.length < 1 || key.length > DEDUPE_KEY_MAX)
    throw new Error(`A job key has 1–${DEDUPE_KEY_MAX} characters`);
}

export async function insertJob(q: HouseholdQueryRunner, job: NewJob): Promise<boolean> {
  checkKey(job.key);
  // The clock, not the transaction's start: the jobs one transaction (a batch) enqueues keep their order.
  const result = await q.query(
    `INSERT INTO jobs (household_id, name, dedupe_key, payload, heavy, traceparent, run_after, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, coalesce($7::timestamptz, clock_timestamp()), clock_timestamp())
     ON CONFLICT (household_id, name, dedupe_key) DO NOTHING`,
    [
      q.householdId,
      job.name,
      job.key,
      JSON.stringify(job.payload ?? null),
      job.heavy,
      job.traceparent,
      job.runAfter?.toISOString() ?? null,
    ],
  );
  if (result.rowCount === 1) await wake(q);
  return result.rowCount === 1;
}

/**
 * `insertJob` for many jobs in one statement: the same conflict rule and one wake-up if a row was inserted. Their times
 * are a microsecond apart, ending now, so they are taken in the given order.
 */
export async function insertJobs(q: HouseholdQueryRunner, jobs: readonly NewJob[]): Promise<void> {
  if (jobs.length === 0) return;
  for (const job of jobs) checkKey(job.key);
  const result = await q.query(
    `INSERT INTO jobs (household_id, name, dedupe_key, payload, heavy, traceparent, run_after, created_at)
     SELECT $1::uuid, j->>'name', j->>'key', j->'payload', (j->>'heavy')::boolean, j->>'traceparent',
            coalesce((j->>'runAfter')::timestamptz, t.at), t.at
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS a(j, n)
       CROSS JOIN LATERAL (SELECT now() - ($3::int - n) * interval '1 microsecond' AS at) t
      ORDER BY n
     ON CONFLICT (household_id, name, dedupe_key) DO NOTHING`,
    [
      q.householdId,
      JSON.stringify(jobs.map((job) => ({ ...job, payload: job.payload ?? null }))),
      jobs.length,
    ],
  );
  if ((result.rowCount ?? 0) > 0) await wake(q);
}
