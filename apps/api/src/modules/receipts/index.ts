// Public interface of the receipts module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { EventSubscription, WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import { transactionCreated, transactionImportMerged } from "../transactions/index.ts";
import {
  eraseHouseholdReceipts,
  MATCH_CREATED_JOB,
  MATCH_MERGED_JOB,
  receiptsAudit,
  receiptsRoutes,
  receiptsWorkerQueue,
  retryMatching,
  type ReceiptsJobPorts,
} from "./adapters/index.ts";
import type { ReceiptRates, ReceiptTransactionsPort } from "./application/index.ts";

/**
 * Receipts entered by hand and their matching with a transaction (BUD-15@import FR 3, FR 12; FLW-42@import FR 4): routes
 * /v1/receipts, behind the release flag `receipts.matching`.
 */
export const receiptsModule = defineModule({
  name: "receipts",
  publishes: [],
  consumes: [
    { name: "transactions.created", version: 1 },
    { name: "transactions.import-merged", version: 1 },
  ],
  routes: receiptsRoutes,
});

export { createReceiptsServices, type ReceiptsServices } from "./adapters/index.ts";

/** A new transaction and a merge of a duplicate become a matching job (src/wiring.ts). */
export const receiptsSubscriptions: readonly EventSubscription[] = [
  { event: transactionCreated, consumer: "receipts", job: MATCH_CREATED_JOB },
  { event: transactionImportMerged, consumer: "receipts", job: MATCH_MERGED_JOB },
];

/** The worker's receipts queue: the repeated matching (BUD-15@import FR 3). `db` is the receipts module's own. */
export function createReceiptsWorkerQueue(
  db: ModuleDatabase,
  options: Pick<ReceiptsJobPorts, "enabled" | "mayWrite"> & {
    readonly audit: Pick<AuditLog, "record">;
    readonly transactions: ReceiptTransactionsPort;
    readonly rates: ReceiptRates;
    readonly now: () => Date;
    readonly newId: () => string;
  },
): WorkerQueue {
  const { enabled, mayWrite, audit, ...deps } = options;
  return receiptsWorkerQueue(db, { enabled, mayWrite, deps: { ...deps, audit: receiptsAudit(audit) } });
}

/** The scheduler's daily task: dead matching jobs go back, waiting receipts are tried again. */
export function createReceiptsMatchingRetry(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
  now: () => number,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households())
        requeued += await retryMatching(db, householdId, new Date(now()));
      return requeued;
    },
  };
}

/** Erasure of a space's receipts (NFR-12@PoC FR 3; ADR-0013): the owner's erasure script only. */
export interface ReceiptsErasure {
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly receipts: number; readonly idempotencyKeys: number; readonly jobs: number }>;
}

/** `db` is the receipts module's own database (`ModuleDatabases.for("receipts")`). */
export function createReceiptsErasure(db: ModuleDatabase): ReceiptsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdReceipts(db, householdId) };
}
