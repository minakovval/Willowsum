import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  JobDeferred,
  defineJobHandler,
  postgresJobStore,
  requeueDeadJobs,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import {
  applyHandOff,
  failHistoryRead,
  markHistoryReadStarted,
  runHistoryParse,
  restoreSkippedRows,
  runOpeningStep,
  OpeningStepDeferred,
  type OpeningStepAccounts,
  runParse,
  runStatementStep,
  StatementStepRefused,
  type BatchesAudit,
  type BatchesDeps,
  type ParsePorts,
  type RestorePorts,
  type StatementAccounts,
  type StatementPorts,
} from "../../application/index.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import { applyTx, batchesTx, historyTx } from "../db/store.ts";
import { statementsTx } from "../db/statements.ts";
import { openingStepsTx } from "../db/opening-steps.ts";
import { openingBalancesTx } from "../db/opening-balances.ts";
import {
  HAND_OFF_JOB,
  OPENING_JOB,
  PARSE_FILE_JOB,
  PARSE_HISTORY_JOB,
  RESTORE_JOB,
  STATEMENT_JOB,
} from "./job.ts";

/**
 * The worker's import-sessions queue (src/wiring.ts): the hand-off's handler writes the audit entry through the audit
 * log's public interface (ADR-0015), holding the job's row lock, so a job whose row was erased writes nothing.
 */
/** The step's rows and the audit hand-off (the same job table) in one transaction. */
const stepTx = (q: Parameters<typeof batchesTx>[0]) => ({
  ...statementsTx(q),
  enqueueHandOff: batchesTx(q).enqueueHandOff,
});

export function batchesWorkerQueue(
  db: ModuleDatabase,
  audit: BatchesAudit,
  /** The parse step's ports (src/wiring.ts, where the worker has file storage); without them no parse job is taken. */
  parse?: { readonly ports: ParsePorts; readonly deps: BatchesDeps },
  /** IMP-16 FR 7: the restore of skipped rows after a rollback; without it no restore job is taken (it waits queued). */
  restore?: {
    readonly ports: (householdId: string) => RestorePorts;
    readonly deps: BatchesDeps;
  },
  /**
   * IMP-17 FR 3, FR 4: the balance step of an applied batch and its give-back after a rollback
   * (`import-sessions.statement-balance`); without it no such job is taken (it waits queued).
   */
  statements?: {
    readonly accounts: StatementAccounts;
    readonly newId: () => string;
    readonly outsideSum?: StatementPorts["outsideSum"];
  },
  /**
   * IMP-08@main-flows FR 8 (issue #2687): the balances the apply could not set (`import-sessions.opening-balance`);
   * without it no such job is taken (it waits queued).
   */
  openings?: {
    readonly accounts: (householdId: string) => OpeningStepAccounts;
    readonly newId: () => string;
    readonly now: () => Date;
  },
): WorkerQueue {
  return {
    store: postgresJobStore(db),
    handlers: [
      defineJobHandler({
        job: HAND_OFF_JOB,
        run: async (job, q) => {
          const { rowCount } = await q.query(
            `SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 FOR UPDATE`,
            [job.householdId, job.id],
          );
          if (!rowCount) return;
          await applyHandOff(audit, job.householdId, job.payload);
        },
      }),
      ...(statements
        ? [
            defineJobHandler({
              job: STATEMENT_JOB,
              // The job's own transaction holds the step's row while the account is asked; the step's «before» is kept in
              // a committed transaction first. A failure repeats the job; a finished step is not run again.
              run: async (job, q) => {
                try {
                  await runStatementStep(
                    {
                      accounts: statements.accounts,
                      own: (work) => db.inHousehold(job.householdId, (own) => work(stepTx(own))),
                      newId: statements.newId,
                      ...(statements.outsideSum ? { outsideSum: statements.outsideSum } : {}),
                    },
                    stepTx(q),
                    job.householdId,
                    job.payload,
                  );
                } catch (error) {
                  // The journal hand-offs of the account are not finished: wait, do not fail (no backoff, no attempt
                  // used; #1158). Past the queue's bound the deferral fails the job visibly, as before.
                  if (error instanceof StatementStepRefused && error.refusal === "postings-pending")
                    throw new JobDeferred();
                  throw error;
                }
              },
            }),
          ]
        : []),
      ...(openings
        ? [
            defineJobHandler({
              job: OPENING_JOB,
              // The job's own transaction holds the step's row while the account is asked, so «Скасувати імпорт» waits.
              run: async (job, q) => {
                try {
                  await runOpeningStep(
                    {
                      accounts: openings.accounts(job.householdId),
                      own: (work) => db.inHousehold(job.householdId, (own) => work(openingBalancesTx(own))),
                      newId: openings.newId,
                      now: openings.now,
                    },
                    {
                      ...openingStepsTx(q),
                      enqueueHandOff: batchesTx(q).enqueueHandOff,
                    },
                    job.payload,
                  );
                } catch (error) {
                  if (error instanceof OpeningStepDeferred) throw new JobDeferred();
                  throw error;
                }
              },
            }),
          ]
        : []),
      ...(restore
        ? [
            defineJobHandler({
              job: RESTORE_JOB,
              // The job's own transaction holds the later batch's row; the module transactions writes in its own, so a
              // failure here repeats the job and the rows are written once (each by its key).
              run: async (job, q) => {
                await restoreSkippedRows(
                  restore.deps,
                  applyTx(q),
                  restore.ports(job.householdId),
                  job.payload,
                );
              },
            }),
          ]
        : []),
      ...(parse
        ? [
            defineJobHandler({
              job: PARSE_FILE_JOB,
              // The job's own transaction holds the file's parse row; its audit hand-offs are queued in it, so a
              // rolled-back parse leaves no entry and the worker writes them once it committed (ADR-0015).
              run: async (job, q) => {
                await runParse(parse.deps, batchesTx(q), parse.ports, job.householdId, job.payload);
              },
            }),
            defineJobHandler({
              job: PARSE_HISTORY_JOB,
              // BUD-21 FR 3: the history file's read, in the job's own transaction like a statement's parse. FR 30: its
              // progress «читання» is committed first, in a transaction of its own, so the step shows it while it runs;
              // an internal error marks the read failed at once (`READ_FAILED`), in the job's transaction after its
              // own work is rolled back to the savepoint — a worker that is stopping gives the job back instead.
              run: async (job, q) => {
                const { parseHistory } = parse.ports;
                // Without the history parser the job fails and stays for the recovery, never a silent success.
                if (!parseHistory) throw new Error("import-sessions: no history parser wired");
                await db.inHousehold(job.householdId, (started) =>
                  markHistoryReadStarted(parse.deps, historyTx(started), job.payload),
                );
                const tx = historyTx(q);
                await q.query(`SAVEPOINT history_read`);
                try {
                  await runHistoryParse(
                    parse.deps,
                    tx,
                    { ...parse.ports, parseHistory },
                    job.householdId,
                    job.payload,
                  );
                } catch (error) {
                  if (job.signal.aborted) throw error;
                  await q.query(`ROLLBACK TO SAVEPOINT history_read`);
                  const ended = await failHistoryRead(
                    parse.deps,
                    tx,
                    job.payload.batchId,
                    job.payload.parseId,
                    "READ_FAILED",
                  );
                  logEvent("import_sessions.history_read_failed", "warn", {
                    "ws.module": "import-sessions",
                    "error.type":
                      error instanceof Error ? error.constructor.name || error.name : typeof error,
                    "ws.ended": ended.length > 0,
                  });
                  return;
                }
                await q.query(`RELEASE SAVEPOINT history_read`);
              },
            }),
          ]
        : []),
    ],
  };
}

/**
 * The scheduler's daily recovery (`import-sessions.hand-off-recovery`, ADR-0015, #249): dead hand-offs go back, and
 * dead parses too — a batch never stays «в обробці» for good — and dead restores of rows skipped as duplicates of a
 * rolled-back batch (IMP-16 FR 7).
 */
export async function requeueDeadHandOffs(db: ModuleDatabase, householdId: string): Promise<number> {
  return (
    (await requeueDeadJobs(db, householdId, HAND_OFF_JOB.name)) +
    (await requeueDeadJobs(db, householdId, PARSE_FILE_JOB.name)) +
    (await requeueDeadJobs(db, householdId, PARSE_HISTORY_JOB.name)) +
    (await requeueDeadJobs(db, householdId, RESTORE_JOB.name)) +
    (await requeueDeadJobs(db, householdId, STATEMENT_JOB.name)) +
    (await requeueDeadJobs(db, householdId, OPENING_JOB.name))
  );
}
