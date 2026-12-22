import { z } from "zod";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJob,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  requeueDeadJobs,
  type JobDefinition,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import { transactionCreated, transactionImportMerged } from "../../../transactions/index.ts";
import { autoMatch, AUTO_MATCH_DAYS, type ReceiptsDeps } from "../../application/index.ts";
import { receiptsTx } from "../db/store.ts";

/**
 * The repeated matching (BUD-15@import FR 3 «повторне зіставлення після кожного імпорту чи синхронізації протягом 14
 * днів»): a job for every new transaction (entered or imported) and every merge of a duplicate, and a daily one — a rate
 * that arrived late, an event lost. Each looks at all the open receipts of the space, so a repeat changes nothing.
 */
export const MATCH_CREATED_JOB = defineJob({
  name: "receipts.match-created",
  schema: transactionCreated.schema,
});
export const MATCH_MERGED_JOB = defineJob({
  name: "receipts.match-merged",
  schema: transactionImportMerged.schema,
});
export const MATCH_DAILY_JOB = defineJob({ name: "receipts.match-daily", schema: z.strictObject({}) });

export interface ReceiptsJobPorts {
  readonly deps: ReceiptsDeps;
  /** The release flag of the space. */
  readonly enabled: (householdId: string) => Promise<boolean>;
  /** Whether the account is still a member of the space who may change its data. */
  readonly mayWrite: (householdId: string, accountId: string) => Promise<boolean>;
}

export function receiptsWorkerQueue(db: ModuleDatabase, ports: ReceiptsJobPorts): WorkerQueue {
  const handler = <S extends z.ZodType>(job: JobDefinition<S>) =>
    defineJobHandler({
      job,
      run: async ({ householdId }, q) => {
        if (!(await ports.enabled(householdId))) return;
        const tx = receiptsTx(q);
        await tx.lock(householdId);
        // A receipt of someone who may no longer change the space's data is left as it is.
        await autoMatch(ports.deps, tx, householdId, null, (r) => ports.mayWrite(householdId, r.createdBy));
      },
    });
  return {
    store: postgresJobStore(db),
    handlers: [handler(MATCH_CREATED_JOB), handler(MATCH_MERGED_JOB), handler(MATCH_DAILY_JOB)],
  };
}

/** The daily pass over one space: its dead jobs go back, and a job is queued while a receipt still waits. */
export async function retryMatching(db: ModuleDatabase, householdId: string, now: Date): Promise<number> {
  let requeued = 0;
  for (const job of [MATCH_CREATED_JOB, MATCH_MERGED_JOB, MATCH_DAILY_JOB])
    requeued += await requeueDeadJobs(db, householdId, job.name);
  await db.inHousehold(householdId, async (q) => {
    const since = new Date(now.getTime() - AUTO_MATCH_DAYS * 86_400_000).toISOString();
    if ((await receiptsTx(q).createdSince(householdId, since)).length === 0) return;
    await enqueueJob(q, MATCH_DAILY_JOB, `match-daily:${now.toISOString().slice(0, 10)}`, {});
  });
  return requeued;
}
