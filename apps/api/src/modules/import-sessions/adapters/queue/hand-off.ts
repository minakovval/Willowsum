import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJobHandler,
  postgresJobStore,
  requeueDeadJobs,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import {
  applyHandOff,
  runHistoryParse,
  restoreSkippedRows,
  runParse,
  type BatchesAudit,
  type BatchesDeps,
  type ParsePorts,
  type RestorePorts,
} from "../../application/index.ts";
import { applyTx, batchesTx, historyTx } from "../db/store.ts";
import { HAND_OFF_JOB, PARSE_FILE_JOB, PARSE_HISTORY_JOB, RESTORE_JOB } from "./job.ts";

/**
 * The worker's import-sessions queue (src/wiring.ts): the hand-off's handler writes the audit entry through the audit
 * log's public interface (ADR-0015), holding the job's row lock, so a job whose row was erased writes nothing.
 */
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
              // BUD-21 FR 3: the history file's read, in the job's own transaction like a statement's parse.
              run: async (job, q) => {
                const { parseHistory } = parse.ports;
                // Without the history parser the job fails and stays for the recovery, never a silent success.
                if (!parseHistory) throw new Error("import-sessions: no history parser wired");
                await runHistoryParse(
                  parse.deps,
                  historyTx(q),
                  { ...parse.ports, parseHistory },
                  job.householdId,
                  job.payload,
                );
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
    (await requeueDeadJobs(db, householdId, RESTORE_JOB.name))
  );
}
