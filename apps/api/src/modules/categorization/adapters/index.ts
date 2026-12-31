// Adapters of categorization: database (ModuleDatabase, schema «categorization»), HTTP, external services.
export {
  SET_CATEGORY_ACTION,
  setCategoryAction,
  TRANSACTIONS_ENTITY,
  transactionsCategoryTarget,
} from "./bulk/transactions.ts";
export { derivationsRun } from "./db/derivations.ts";
export { spaceHistoryIds } from "./db/space-history.ts";
export { eraseHouseholdCategorization } from "./db/erasure.ts";
export { presentRun, startAndDerive } from "./http/derivations.ts";
export { ruleCount, rulesTx } from "./db/rules.ts";
export { categorizationTx, transactionsWithAnyCategory, transactionsWithCategories } from "./db/store.ts";
export { categorizationRoutes } from "./http/routes.ts";
export {
  categorizationAudit,
  derivationFailed,
  createCategorizationServices,
  systemCategoriesOf,
  transferCategoryOf,
  type CategorizationServices,
  type HistoryPorts,
} from "./http/services.ts";
export {
  AUDIT_JOB,
  CATEGORY_MERGED_JOB,
  HAND_OFF_JOB,
  HISTORY_DERIVATION_JOB,
  IMPORT_MERGED_JOB,
  IMPORT_UNMERGED_JOB,
  RULE_RUN_PART_JOB,
  TRANSACTION_CREATED_JOB,
  newTransactionsQueued,
} from "./queue/job.ts";
export { RULE_SCAN_MAX } from "./http/services.ts";
export { carryUnlessRolledBack, categorizationWorkerQueue, requeueDeadJobsOf } from "./queue/worker.ts";
