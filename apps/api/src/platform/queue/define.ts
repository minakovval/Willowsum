import type { z } from "zod";
import type { HouseholdQueryRunner } from "../db/module-db.ts";

/**
 * Background jobs (ARC-04, NFR-05 FR 6). A job belongs to one module and one household; its payload is checked
 * by a schema when it is enqueued and again when it runs. Every job must be idempotent (FR 3): a job runs
 * at least once, and its effects in the module's database commit in the same transaction that marks it done,
 * so a failed or interrupted run leaves nothing behind and the retry gives the same result.
 */
export interface JobDefinition<S extends z.ZodType = z.ZodType> {
  /** `<module>.<job>` in kebab-case, e.g. `import-sessions.parse-file`. */
  readonly name: string;
  readonly schema: S;
  /**
   * A heavy job (an import, OCR): the worker runs at most `heavyLimit` of them at a time across all spaces, and at most
   * `heavyPerSpace` of one space (ARC-04@accounts FR 5).
   */
  readonly heavy?: boolean;
  /**
   * A background job (a derivation nobody waits for, such as the category a rule sets): the worker offers it only the
   * slots no other job of any module wants in that pass, so a backlog of it never keeps a foreground job — a journal
   * hand-off a balance waits for — without a slot (ARC-04 FR 5, #1191). Modules still take turns among themselves in
   * each tier. Default: a foreground job.
   */
  readonly background?: boolean;
  /**
   * A light job only (NFR-04): a job on its first attempt takes up to `batch - 1` more queued jobs of the same name of
   * its space into its transaction. If anything in the batch fails, all of it rolls back and the claimed job runs alone,
   * so attempts, backoff and dead letters are those of single handling. A handler of such a job must not wait, outside
   * `q`, for a lock that a job handled earlier in the batch may hold.
   */
  readonly batch?: number;
  /** How long a worker holds the job before another may take it (default DEFAULT_LEASE_MS). */
  readonly leaseMs?: number;
}

/** What a handler gets: the job, its validated payload and the household transaction it runs in. */
export interface JobContext<P> {
  readonly id: string;
  readonly householdId: string;
  /** The key the job was enqueued with (for an event's consumer: the event id). */
  readonly key: string;
  readonly payload: P;
  /** 1 for the first run, up to MAX_ATTEMPTS. */
  readonly attempt: number;
  /** Aborted when the worker stops: a handler that gives up returns the job to the queue without using an attempt. */
  readonly signal: AbortSignal;
}

export interface JobHandler<S extends z.ZodType = z.ZodType> {
  readonly job: JobDefinition<S>;
  /** Runs inside the module's household transaction; the job is marked done in the same transaction. */
  readonly run: (job: JobContext<z.infer<S>>, q: HouseholdQueryRunner) => Promise<void>;
  /** A batch in one step (`JobDefinition.batch`); without it the worker calls `run` for each job in turn. */
  readonly runMany?: (jobs: readonly JobContext<z.infer<S>>[], q: HouseholdQueryRunner) => Promise<void>;
  /**
   * Asked in the batch's transaction before any of its jobs runs: false — this batch is not safe, so the claimed job runs
   * alone and the others stay queued.
   */
  readonly batchable?: (jobs: readonly JobContext<z.infer<S>>[], q: HouseholdQueryRunner) => Promise<boolean>;
}

/** FR 4: a job runs at most 8 times; after the 8th failure it goes to the dead-letter queue. */
export const MAX_ATTEMPTS = 8;
export const RETRY_BASE_MS = 10_000;
export const RETRY_MAX_MS = 60 * 60 * 1000;
export const DEFAULT_LEASE_MS = 5 * 60 * 1000;
export const DEDUPE_KEY_MAX = 200;
/** A deferred job waits this long before it runs again (fixed, not growing), unless the handler names another delay. */
export const DEFER_DELAY_MS = 5_000;
/** A job may be deferred for at most this long counted from its creation; after that the deferral is a failure. */
export const DEFER_MAX_WAIT_MS = 30 * 60 * 1000;

/**
 * Thrown by a handler that waits for a precondition another module has not met yet (the journal hand-offs a balance
 * job needs): the job is not failed but put back for a short fixed delay, and the attempt it used is given back, so
 * waiting never exhausts the 8 attempts that are meant for real failures (ARC-04 FR 4, #1158). The wait is bounded:
 * once the job is older than `maxWaitMs` the deferral counts as a failure, with backoff and attempts as any other.
 * The handler's work in its transaction is rolled back, as for a failure.
 */
export class JobDeferred extends Error {
  readonly delayMs: number | undefined;
  readonly maxWaitMs: number;
  constructor(options: { delayMs?: number; maxWaitMs?: number } = {}) {
    super("job deferred");
    this.name = "JobDeferred";
    this.delayMs = options.delayMs;
    this.maxWaitMs = options.maxWaitMs ?? DEFER_MAX_WAIT_MS;
    if (this.delayMs !== undefined && !(this.delayMs >= 0))
      throw new RangeError("delayMs must not be negative");
    if (!(this.maxWaitMs >= 0)) throw new RangeError("maxWaitMs must not be negative");
  }
}

const JOB_NAME_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

export function defineJob<S extends z.ZodType>(definition: JobDefinition<S>): JobDefinition<S> {
  if (!JOB_NAME_RE.test(definition.name) || definition.name.length > 128)
    throw new Error(`Job name «${definition.name}» must be <module>.<job> in kebab-case`);
  if (
    definition.leaseMs !== undefined &&
    !(Number.isInteger(definition.leaseMs) && definition.leaseMs >= 1000)
  )
    throw new Error(`Job ${definition.name}: leaseMs must be an integer of at least 1000`);
  if (definition.batch !== undefined) {
    if (definition.heavy) throw new Error(`Job ${definition.name}: a heavy job takes no batch`);
    if (!(Number.isInteger(definition.batch) && definition.batch >= 2))
      throw new Error(`Job ${definition.name}: batch must be an integer of at least 2`);
  }
  return definition;
}

export function defineJobHandler<S extends z.ZodType>(handler: JobHandler<S>): JobHandler {
  return handler as unknown as JobHandler;
}

/**
 * FR 4: exponential delay before the next attempt — 10 s after the first failure, doubling each time, at most
 * one hour (10 s, 20 s, 40 s … 640 s before the 8th attempt).
 */
export function retryDelayMs(failedAttempt: number): number {
  const exponent = Math.max(0, Math.min(failedAttempt - 1, 30));
  return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
}
