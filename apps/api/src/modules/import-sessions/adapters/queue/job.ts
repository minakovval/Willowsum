import { z } from "zod";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { defineJob, enqueueJob } from "../../../../platform/queue/index.ts";
import {
  HAND_OFF_ACTIONS,
  handOffKey,
  type BatchHandOff,
  type ParseJob,
  type RestoreJob,
  type StatementJob,
} from "../../application/index.ts";

// States, counts, formats and reason codes only: never a file's name or content (IMP-01 FR 19).
const value = z.string().max(1000).nullable();

/** The payload of `import-sessions.hand-off` (application/batches.ts `BatchHandOff`), checked when enqueued and run. */
const handOffSchema = z.strictObject({
  entityId: z.uuid(),
  actorAccountId: z.uuid().nullable(),
  action: z.enum(HAND_OFF_ACTIONS),
  changeId: z.uuid(),
  changes: z
    .array(
      z.strictObject({
        field: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,62}$/),
        before: value,
        after: value,
      }),
    )
    .max(200),
}) satisfies z.ZodType<BatchHandOff>;

/**
 * ARC-04 FR 2, FR 3: the hand-off of a batch's change to the audit log (IMP-01 FR 21), in the import-sessions queue
 * (migrations/0002_queue.sql). Light; the worker retries it up to 8 times, then it is dead-lettered (ADR-0014) and put
 * back daily (`import-sessions.hand-off-recovery`).
 */
export const HAND_OFF_JOB = defineJob({ name: "import-sessions.hand-off", schema: handOffSchema });

/** Enqueues the hand-off in the caller's import-sessions transaction; the same change twice is one job. */
export async function enqueueHandOff(q: HouseholdQueryRunner, handOff: BatchHandOff): Promise<void> {
  await enqueueJob(q, HAND_OFF_JOB, handOffKey(handOff), handOff as z.infer<typeof handOffSchema>);
}

/** The payload of `import-sessions.parse-file`: ids only, never a value of the file (ADR-0015). */
const parseSchema = z.strictObject({
  batchId: z.uuid(),
  batchFileId: z.uuid(),
  parseId: z.uuid(),
  initial: z.boolean().optional(),
  oldReading: z.boolean().optional(),
  picked: z.boolean().optional(),
  // ENG-05@engine FR 10: the amount columns of the reading being replaced — numbers of columns and records only.
  columns: z
    .array(
      z.strictObject({
        table: z.int().nonnegative(),
        column: z.union([z.int(), z.strictObject({ out: z.int(), in: z.int() })]).nullable(),
      }),
    )
    .max(1000)
    .optional(),
}) satisfies z.ZodType<ParseJob>;

/** The parse runs in its worker for up to PARSE_LIMITS.timeoutMs (10 min, IMP-19@main-flows FR 2); the lease must outlive it plus the seal and the write. */
const PARSE_LEASE_MS = 15 * 60 * 1000;

/**
 * The parse of one accepted file of a batch (IMP-01 FR 5; IMP-19 FR 4: in the background). Heavy (ARC-04 FR 5): the
 * worker runs at most its heavy limit of them at a time across all spaces (each parse worker takes up to 2 GiB and
 * 10 min, `PARSE_LIMITS`). Retried like any job; a dead one goes back daily (`import-sessions.hand-off-recovery`).
 */
export const PARSE_FILE_JOB = defineJob({
  name: "import-sessions.parse-file",
  schema: parseSchema,
  heavy: true,
  leaseMs: PARSE_LEASE_MS,
});

/** Enqueues the parse in the caller's import-sessions transaction; one job per request and file. */
export async function enqueueParse(q: HouseholdQueryRunner, job: ParseJob): Promise<void> {
  await enqueueJob(q, PARSE_FILE_JOB, `parse:${job.batchFileId}:${job.parseId}`, job);
}

/**
 * BUD-21@PoC FR 3, FR 6: the read of a history file (its upload, or a re-read with the user's corrections) in the
 * isolated parse worker. Heavy, like a statement's parse; a dead one goes back daily (`import-sessions.hand-off-recovery`).
 */
export const PARSE_HISTORY_JOB = defineJob({
  name: "import-sessions.parse-history",
  schema: parseSchema,
  heavy: true,
  leaseMs: PARSE_LEASE_MS,
});

/** Enqueues the history file's read in the caller's import-sessions transaction; one job per read. */
export async function enqueueHistoryParse(q: HouseholdQueryRunner, job: ParseJob): Promise<void> {
  await enqueueJob(q, PARSE_HISTORY_JOB, `history:${job.batchFileId}:${job.parseId}`, job);
}

/** The payload of `import-sessions.restore-skipped`: the id of the rolled-back batch, never a value of a file. */
const restoreSchema = z.strictObject({ batchId: z.uuid() }) satisfies z.ZodType<RestoreJob>;

/**
 * IMP-16@PoC FR 7, AC3: after a batch is rolled back, the rows later batches skipped as duplicates of its transactions
 * are written as those batches' own (application/restore.ts). Queued in the transaction that finishes the rollback, so
 * a rollback and its restore are never apart; light; retried like any job, and a dead one goes back daily
 * (`import-sessions.hand-off-recovery`).
 */
export const RESTORE_JOB = defineJob({ name: "import-sessions.restore-skipped", schema: restoreSchema });

/** Enqueues the restore in the caller's import-sessions transaction; one job per rolled-back batch. */
export async function enqueueRestore(q: HouseholdQueryRunner, job: RestoreJob): Promise<void> {
  await enqueueJob(q, RESTORE_JOB, `restore:${job.batchId}`, job);
}

/** The payload of `import-sessions.statement-balance`: ids only, never an amount or a value of a file (ADR-0015). */
const statementSchema = z.strictObject({
  batchId: z.uuid(),
  batchFileId: z.uuid(),
  direction: z.enum(["apply", "rollback"]),
  actorAccountId: z.uuid(),
}) satisfies z.ZodType<StatementJob>;

/**
 * IMP-17@PoC FR 3, FR 4: the closing balance of an applied file goes to its account (`direction: "apply"`), and a rollback
 * of the batch gives the adjustment back (`"rollback"`; application/statements.ts). Queued in the transaction of the apply
 * and of the rollback, so none is lost and a rolled-back transaction leaves none; light; retried like any job, but «postings-pending» defers it
 * (a fixed short delay, no attempt used, bounded in time; `JobDeferred`, #1158), and a dead one goes back daily (`import-sessions.hand-off-recovery`).
 */
export const STATEMENT_JOB = defineJob({
  name: "import-sessions.statement-balance",
  schema: statementSchema,
});

/** Enqueues the step in the caller's import-sessions transaction; one job per batch, file and direction. */
export async function enqueueStatement(q: HouseholdQueryRunner, job: StatementJob): Promise<void> {
  await enqueueJob(q, STATEMENT_JOB, `statement:${job.direction}:${job.batchId}:${job.batchFileId}`, job);
}

/** The payload of `import-sessions.opening-balance`: ids and a currency code only, never the figure (ADR-0015). */
const openingSchema = z.strictObject({
  batchId: z.uuid(),
  accountId: z.uuid(),
  currency: z.string().regex(/^[A-Z][A-Z0-9]{2,9}$/u),
});

/** IMP-08@main-flows FR 8 (issue #2687): a balance the apply could not set, once the journal has taken the rows. */
export const OPENING_JOB = defineJob({ name: "import-sessions.opening-balance", schema: openingSchema });

/** Enqueues it in the caller's import-sessions transaction; one job per batch, account and currency. */
export async function enqueueOpening(
  q: HouseholdQueryRunner,
  job: z.infer<typeof openingSchema>,
): Promise<void> {
  await enqueueJob(q, OPENING_JOB, `opening:${job.batchId}:${job.accountId}:${job.currency}`, job);
}
