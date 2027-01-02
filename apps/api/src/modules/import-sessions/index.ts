// Public interface of the import-sessions module (ARC-01 FR 2). Other modules import only this file.
import { shortFileName } from "@willowsum/domain-kernel";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { eraseHouseholdImports } from "./adapters/db/erasure.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import type { CategoryUsage, FileCategoryCreation, ImportedCategoryRemoval } from "../categories/index.ts";
import type { FileStorage } from "../file-storage/index.ts";
import type { AccountDirectory, FileAccountCreation, ImportedAccountRollback } from "../accounts/index.ts";
import type { SpaceKeys } from "../household/index.ts";
import { planImport } from "../duplicate-matching/index.ts";
import type { ImportedTransactions } from "../transactions/index.ts";
import {
  applyTx,
  applicationsTx,
  batchesAudit,
  batchesTx,
  batchesWorkerQueue,
  fileOriginals,
  historyTx,
  importSessionsRoutes,
  parsePorts,
  requeueDeadHandOffs,
  type ParseModules,
  spaceTx,
} from "./adapters/index.ts";
import {
  type StoredApplication,
  applyHandOff,
  deleteStaleBatches,
  derivationRows,
  readinessOf,
  recordChecks,
  cleanupPortsFor,
  recoverStuckApplications,
  recoverStuckRollbacks,
  type BatchReadiness,
  type DerivationSourceRow,
  type RollbackPorts,
  type StatementAccounts,
  type StatementPorts,
  type FileReview,
  type RecordInput,
  balanceSnapshot,
} from "./application/index.ts";

export const importSessionsModule = defineModule({
  name: "import-sessions",
  publishes: [],
  consumes: [],
  routes: importSessionsRoutes,
});

export {
  createImportSessionsServices,
  createAccountIbanTails,
  createOriginalService,
  HAND_OFF_JOB,
  PARSE_FILE_JOB,
  PARSE_HISTORY_JOB,
  RESTORE_JOB,
  type ApplyServices,
  type AccountCreationGate,
  type CategoryCreationGate,
  type ImportSessionsServices,
  type ParseModules,
  type ParseServices,
  type PreviewServices,
} from "./adapters/index.ts";
export { BatchNotFoundError } from "./application/index.ts";

/** IMP-07 FR 8–12 (main.ts): the re-parse's ports over the other modules, the same as the parse job's. */
export const createImportParsePorts = parsePorts;
export type { OriginalService, StatementAccounts } from "./application/index.ts";
// ENG-09@engine FR 3: what account memory offers for a parse's open fields (`SealedParse.remembered`).
export type { RememberedField, RememberedTable } from "./application/account-memory.ts";
export {
  BATCH_LIMITS,
  BATCH_STATES,
  canMove,
  PARSE_FILES_PER_HOUR,
  UNAPPLIED_RETENTION_DAYS,
} from "./domain/index.ts";
export type { BatchState } from "./domain/index.ts";
export {
  APPLICATION_COUNTS_MAX,
  APPLY_ROWS_MAX,
  APPLY_UNSUPPORTED,
  STUCK_AFTER_MS,
  ApplicationResultError,
  ROW_ISSUES,
  READINESS_CODES,
  READINESS_MESSAGES,
} from "./application/index.ts";
export type {
  ApplicationResult,
  StoredApplication,
  BalanceChoice,
  BatchReadiness,
  DecisionInput,
  FilePlan,
  FileReview,
  Readiness,
  ReadinessCode,
  RecordInput,
  Refusal,
} from "./application/index.ts";

/**
 * IMP-05@PoC part 2 (wave 2 row 42): the batch's review for the steps that are not routes yet. `record` keeps one
 * accepted file's checks from the parse (file-parsers `StatementChecks`) with the history gap against the last applied
 * statement of the same account in the space (FR 3); the batch must be «в обробці» (the parse step calls it).
 * `readiness` is FR 11: the refusals and each file's plan (balance choice, excluded, flipped and forced rows, readings,
 * the date order) — the apply step refuses unless `ready`.
 */
export function createImportSessionsReview(options: {
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  readonly now: () => number;
  readonly newId: () => string;
}): {
  record(householdId: string, input: RecordInput): Promise<FileReview>;
  readiness(householdId: string, batchId: string): Promise<BatchReadiness>;
} {
  const audit = batchesAudit(options.audit);
  const deps = { newId: options.newId, now: () => new Date(options.now()) };
  return {
    async record(householdId, input) {
      const { result, handOffs } = await options.db.inHousehold(householdId, (q) =>
        recordChecks(deps, batchesTx(q), input),
      );
      // The entries right away; a failure leaves them to the worker (the jobs are queued, ARC-04 FR 2).
      for (const h of handOffs) await applyHandOff(audit, householdId, h).catch(() => undefined);
      return result;
    },
    readiness: (householdId, batchId) =>
      options.db.inHousehold(householdId, (q) => readinessOf(batchesTx(q), batchId)),
  };
}

/**
 * BUD-21@PoC FR 7–11, FR 17, FR 24 (wave 2 row 235): a confirmed history file's rows for module categorization's
 * derivation of rules (`HistoryRowsSource`, src/main.ts and src/wiring.ts) — the categorised rows with the space's
 * category of their label, the matched account, the currency and the tags; `existing` — which batches are still
 * stored. Read only; `keys` opens the sealed read and answers, `accounts` gives a matched account's currency.
 */
export function createHistoryDerivationRows(options: {
  readonly db: ModuleDatabase;
  readonly keys: Pick<SpaceKeys, "openBytes">;
  readonly accounts: Pick<AccountDirectory, "postingAccount">;
}): {
  rows(householdId: string, batchId: string): Promise<DerivationSourceRow[] | null>;
  existing(householdId: string, batchIds: readonly string[]): Promise<ReadonlySet<string>>;
} {
  return {
    rows: (householdId, batchId) =>
      options.db.inHousehold(householdId, (q) =>
        derivationRows(
          historyTx(q),
          (purpose, sealed) => options.keys.openBytes(householdId, purpose, sealed),
          batchId,
          async (accountId) => {
            const account = await options.accounts.postingAccount(householdId, accountId);
            const currencies = new Set(account?.subaccounts.map((s) => s.currency) ?? []);
            return currencies.size === 1 ? [...currencies][0]! : null;
          },
        ),
      ),
    existing: createHistoryBatchDirectory(options.db).existing,
  };
}

/**
 * FIN-03@main-flows FR 5: whether a batch (any kind, not being deleted) is one of the space's, and the names of the
 * space's batch files (by batch file id; a file of another space or of a batch being deleted is not in the answer).
 */
export function createImportBatchDirectory(db: ModuleDatabase): {
  known(householdId: string, batchId: string): Promise<boolean>;
  fileNames(householdId: string, fileIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
} {
  return {
    known: (householdId, batchId) =>
      db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query(
          `SELECT 1 FROM batches WHERE household_id = $1 AND id = $2 AND deleting_at IS NULL`,
          [householdId, batchId],
        );
        return rows.length > 0;
      }),
    fileNames: (householdId, fileIds) =>
      db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{ id: string; file_name: string }>(
          `SELECT f.id, f.file_name FROM batch_files f
             JOIN batches b ON b.household_id = f.household_id AND b.id = f.batch_id
            WHERE f.household_id = $1 AND f.id = ANY($2::uuid[]) AND b.deleting_at IS NULL`,
          [householdId, fileIds],
        );
        return new Map(rows.map((r) => [r.id, shortFileName(r.file_name)]));
      }),
  };
}

/** BUD-21@PoC FR 24 (row 235): which history batches a space still stores — for the daily sweep of derivations. */
export function createHistoryBatchDirectory(db: ModuleDatabase): {
  existing(householdId: string, batchIds: readonly string[]): Promise<ReadonlySet<string>>;
} {
  return {
    existing: (householdId, batchIds) =>
      batchIds.length === 0
        ? Promise.resolve(new Set<string>())
        : db.inHousehold(householdId, (q) => historyTx(q).historyBatches(batchIds)),
  };
}

/**
 * IMP-04@PoC a) (wave 2 row 43). `sameFileApplied` is FR 3: the applied batch with a file of the same content (SHA-256
 * of the bytes) as this batch file for the same account, or null. `find` is FR 7: the stored result of the batch's
 * apply (`POST /v1/import/batches/{batchId}/apply`).
 */
export function createImportSessionsApplications(options: { readonly db: ModuleDatabase }): {
  sameFileApplied(householdId: string, batchFileId: string, accountId: string): Promise<string | null>;
  find(householdId: string, batchId: string): Promise<StoredApplication | null>;
} {
  return {
    sameFileApplied: (householdId, batchFileId, accountId) =>
      options.db.inHousehold(householdId, (q) => applicationsTx(q).sameFileApplied(batchFileId, accountId)),
    find: (householdId, batchId) =>
      options.db.inHousehold(householdId, (q) => applicationsTx(q).find(batchId)),
  };
}

/**
 * The worker's import-sessions queue (ARC-04 FR 2, FR 3; src/wiring.ts): the audit hand-off jobs (FR 21) and, with
 * `parse`, the parse of each accepted file (FR 5; a heavy job: at most the worker's heavy limit at a time).
 */
export function createImportSessionsWorkerQueue(
  db: ModuleDatabase,
  audit: Pick<AuditLog, "record">,
  parse?: { readonly modules: ParseModules; readonly now: () => number; readonly newId: () => string },
  /**
   * IMP-16 FR 7: the restore of rows skipped as duplicates of a batch that is rolled back (`import-sessions.restore-skipped`).
   * `keys` opens the sealed parse of the later batch, `transactions` writes the rows.
   */
  restore?: {
    readonly keys: Pick<SpaceKeys, "openBytes">;
    readonly transactions: Pick<ImportedTransactions, "restore" | "rolledBackAmong">;
    /** IMP-01@engine FR 3: as the apply's (`ApplyServices.pendingOutsideBalance`); omitted — off. */
    readonly pendingOutsideBalance?: (householdId: string) => Promise<boolean>;
    /** #1802: module accounts' wallets of an account, to make again a wallet the cancelled batch added. */
    readonly accounts?: {
      walletCurrencies(householdId: string, accountId: string): Promise<readonly string[] | null>;
      /** #1814: takes back a wallet the restore made when its write then failed. */
      removeImportedWallet?(
        householdId: string,
        actorAccountId: string,
        accountId: string,
        currency: string,
      ): Promise<unknown>;
    };
    /** BUD-14@PoC FR 19: module categorization's `ImportMerchants`, as the apply's (`ApplyServices.merchants`). */
    readonly merchants?: {
      merchantsOf(
        householdId: string,
        descriptions: readonly (string | null)[],
        counterparties?: readonly (string | null)[],
      ): Promise<(string | null)[]>;
    };
    /** #1724: module categories' `match`, to check the categories the file's labels name before the rows get them. */
    readonly categories?: Pick<FileCategoryCreation, "match">;
    readonly now: () => number;
    readonly newId: () => string;
  },
  /**
   * IMP-17 FR 3, FR 4: the balance step of an applied batch and its give-back after a rollback
   * (`import-sessions.statement-balance`): module accounts' `AccountStatements`, by shape; `outsideSum` is module
   * transactions' `createImportOutsideSum`.
   */
  statements?: {
    readonly accounts: StatementAccounts;
    readonly newId: () => string;
    readonly outsideSum?: StatementPorts["outsideSum"];
  },
  /**
   * IMP-08@main-flows FR 8 (issue #2687): the balances an apply could not set (`import-sessions.opening-balance`):
   * module accounts' `FileAccountCreation` and `openingBalanceOf`.
   */
  openings?: {
    readonly accounts: Pick<FileAccountCreation, "setOpeningBalance" | "balanceState"> &
      Pick<ImportedAccountRollback, "openingBalanceOf">;
    readonly now: () => number;
    readonly newId: () => string;
  },
): WorkerQueue {
  return batchesWorkerQueue(
    db,
    batchesAudit(audit),
    parse
      ? {
          ports: parsePorts(parse.modules),
          deps: { newId: parse.newId, now: () => new Date(parse.now()) },
        }
      : undefined,
    restore
      ? {
          ports: (householdId: string) => ({
            open: (purpose: string, sealed: Uint8Array) =>
              restore.keys.openBytes(householdId, purpose, sealed),
            rolledBackAmong: (ids: readonly string[]) =>
              restore.transactions.rolledBackAmong(householdId, ids),
            plan: (deps, request) => planImport(deps, householdId, request),
            ...(restore.pendingOutsideBalance
              ? { pendingOutsideBalance: () => restore.pendingOutsideBalance!(householdId) }
              : {}),
            ...(restore.accounts
              ? {
                  walletCurrencies: (accountId: string) =>
                    restore.accounts!.walletCurrencies(householdId, accountId),
                  ...(restore.accounts.removeImportedWallet
                    ? {
                        removeWallet: (actorId: string, accountId: string, currency: string) =>
                          restore.accounts!.removeImportedWallet!(householdId, actorId, accountId, currency),
                      }
                    : {}),
                }
              : {}),
            ...(restore.merchants
              ? {
                  merchantsOf: (
                    descriptions: readonly (string | null)[],
                    counterparties?: readonly (string | null)[],
                  ) => restore.merchants!.merchantsOf(householdId, descriptions, counterparties),
                }
              : {}),
            ...(restore.categories
              ? {
                  matchCategories: (labels: readonly string[], ids: readonly string[]) =>
                    restore.categories!.match(householdId, labels, ids),
                }
              : {}),
            restore: (input, plan) => restore.transactions.restore(householdId, input, plan),
          }),
          deps: { newId: restore.newId, now: () => new Date(restore.now()) },
        }
      : undefined,
    statements,
    openings
      ? {
          accounts: (householdId: string) => ({
            balanceState: (accountId: string, currency: string) =>
              openings.accounts.balanceState?.(householdId, accountId, currency) ?? Promise.resolve(null),
            setOpeningBalance: (actorId, accountId, balance, said) =>
              openings.accounts.setOpeningBalance(householdId, actorId, accountId, balance, said),
            openingBalanceOf: (accountId: string, currency: string) =>
              openings.accounts.openingBalanceOf(householdId, accountId, currency),
          }),
          newId: openings.newId,
          now: () => new Date(openings.now()),
        }
      : undefined,
  );
}

/** The scheduler's daily recovery of the hand-off (ARC-04 FR 4, #249): dead hand-off jobs go back to the queue. */
export function createImportSessionsHandOffRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households()) requeued += await requeueDeadHandOffs(db, householdId);
      return requeued;
    },
  };
}

/**
 * The scheduler's daily recovery of applies stuck «in progress» (IMP-01@PoC FR 11, IMP-04@PoC FR 7; #654): in every
 * space, an apply whose request ended after it stored its result «in progress» and that nobody retried for
 * `STUCK_AFTER_MS` is settled with module transactions — its rows written: finished with their counts and its audit
 * entry; not written: given up, the batch back in its state. Also a rollback whose request ended after module
 * transactions rolled the batch back (IMP-16@PoC FR 3, FR 9): the batch «відкочено» with the recorded mode, actor and
 * count, and its audit entry. Returns how many were settled or finished.
 */
export function createImportSessionsApplyRecovery(options: {
  readonly db: ModuleDatabase;
  readonly transactions: Pick<
    ImportedTransactions,
    "settle" | "rolledBackSince" | "releasePairs" | "accountsHolding" | "walletTotal"
  >;
  /**
   * G4 (IMP-16@main-flows FR 3, issue #1653): the accounts and categories steps of a cancel the request of which ended
   * after the transactions were rolled back, and the balances of an apply that ended after its rows were written.
   * Absent — those two steps are left to the person's retry.
   */
  readonly cleanup?: {
    readonly accounts: Pick<FileAccountCreation, "setOpeningBalance" | "balanceState"> &
      Pick<
        ImportedAccountRollback,
        "restoreOpeningBalance" | "removeImportedAccount" | "removeImportedWallet" | "openingBalanceOf"
      > &
      Partial<Pick<ImportedAccountRollback, "statementState">>;
    readonly categories: Pick<ImportedCategoryRemoval, "remove">;
  };
  readonly audit: Pick<AuditLog, "record">;
  readonly households: () => Promise<readonly string[]>;
  readonly now: () => number;
  readonly newId: () => string;
}): { run(): Promise<number> } {
  const audit = batchesAudit(options.audit);
  const deps = { newId: options.newId, now: () => new Date(options.now()) };
  return {
    async run() {
      let settled = 0;
      let failed = 0;
      for (const householdId of await options.households()) {
        try {
          const run: RollbackPorts["run"] = (work) =>
            options.db.inHousehold(householdId, (q) => work(applyTx(q)));
          const applies = await recoverStuckApplications(deps, {
            run,
            settle: (input) => options.transactions.settle(householdId, input),
            ...(options.cleanup?.accounts.statementState
              ? {
                  statementState: (accountId: string, currency: string) =>
                    options.cleanup!.accounts.statementState!(householdId, accountId, currency),
                }
              : {}),
            ...(options.cleanup
              ? {
                  balances: (actorId: string) => ({
                    setOpeningBalance: ({ accountId, ...balance }, said) =>
                      options.cleanup!.accounts.setOpeningBalance(
                        householdId,
                        actorId,
                        accountId,
                        balance,
                        said,
                      ),
                    openingBalanceOf: (accountId: string, currency: string) =>
                      options.cleanup!.accounts.openingBalanceOf(householdId, accountId, currency),
                    ...(options.cleanup!.accounts.balanceState
                      ? {
                          balanceSnapshot: (input) =>
                            balanceSnapshot(
                              {
                                balanceState: (h, a, c) => options.cleanup!.accounts.balanceState!(h, a, c),
                              },
                              options.transactions,
                              householdId,
                              input,
                              deps.now(),
                            ),
                        }
                      : {}),
                  }),
                }
              : {}),
          });
          // The entries right away; a failure leaves them to the worker (the jobs are queued, ARC-04 FR 2).
          for (const h of applies.handOffs) await applyHandOff(audit, householdId, h).catch(() => undefined);
          const rollbacks = await recoverStuckRollbacks(
            deps,
            run,
            (since, before) => options.transactions.rolledBackSince(householdId, since, before),
            // IMP-16 FR 6: the refund and hold pairs of the rolled-back transactions are taken apart before the finish.
            (batchId, actorId) => options.transactions.releasePairs(householdId, batchId, actorId),
            options.cleanup
              ? cleanupPortsFor(householdId, {
                  accounts: options.cleanup.accounts,
                  categories: options.cleanup.categories,
                  transactions: options.transactions,
                })
              : undefined,
          );
          for (const h of rollbacks.handOffs)
            await applyHandOff(audit, householdId, h).catch(() => undefined);
          settled += applies.result.settled + rollbacks.result.finished;
          // An apply or a rollback that could not be finished stays for the next run: the task fails (a count only).
          if (applies.result.failed > 0 || rollbacks.result.failed > 0) failed += 1;
        } catch {
          // One space's failure does not keep the others'; the task still fails (a count, never the space).
          failed += 1;
        }
      }
      if (failed > 0) throw new Error(`import-sessions.apply-recovery failed in ${failed} space(s)`);
      return settled;
    },
  };
}

/**
 * The scheduler's daily cleanup (IMP-01@PoC FR 20, AC9; IMP-19@PoC FR 6, AC2): in every space, unapplied batches 30
 * days after their last action go with their originals; applied and rolled-back ones stay. Returns how many went.
 */
export function createImportSessionsCleanup(options: {
  readonly db: ModuleDatabase;
  readonly files: Pick<FileStorage, "store" | "receive" | "remove" | "link" | "open"> &
    Partial<Pick<FileStorage, "budget">>;
  readonly audit: Pick<AuditLog, "record">;
  readonly households: () => Promise<readonly string[]>;
  readonly now: () => number;
  readonly newId: () => string;
}): { run(): Promise<number> } {
  const originals = fileOriginals(options.files);
  const audit = batchesAudit(options.audit);
  const deps = { newId: options.newId, now: () => new Date(options.now()) };
  return {
    async run() {
      let deleted = 0;
      let failed = 0;
      for (const householdId of await options.households()) {
        try {
          const { result, handOffs } = await deleteStaleBatches(
            deps,
            // BUD-21 FR 24, AC30: history files' batches go after 30 days without an action too.
            spaceTx(options.db, householdId, "any"),
            originals,
            householdId,
          );
          deleted += result;
          // The entries right away; a failure leaves them to the worker (the jobs are queued, ARC-04 FR 2).
          for (const h of handOffs) await applyHandOff(audit, householdId, h).catch(() => undefined);
        } catch {
          // One space's failure does not keep the others' batches; the task still fails (a count, never the space).
          failed += 1;
        }
      }
      if (failed > 0) throw new Error(`import-sessions.cleanup failed in ${failed} space(s)`);
      return deleted;
    },
  };
}

export interface ImportSessionsErasure {
  eraseHousehold(householdId: string): Promise<{ readonly batches: number; readonly jobs: number }>;
}

/** `db` is the import-sessions module's own database (`ModuleDatabases.for("import-sessions")`). */
export function createImportSessionsErasure(db: ModuleDatabase): ImportSessionsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdImports(db, householdId) };
}

// NFR-01@PoC FR 3: the sealed values of a space, for the data-key rotation (scripts/kms-rotate-data-keys.ts).
export { importSessionsResealPart } from "./adapters/db/reseal.ts";

/**
 * BUD-01@PoC FR 12 (wiring in src/main.ts): the batch's record of made categories (`batch_created_categories`) is a
 * history, not a holder: it does not block the deletion of a category the batch made (the reader of the record checks
 * that each id still exists). It answers the usage question with «none», so the module is named in the wiring.
 */
export function createImportSessionsCategoryUsage(db: ModuleDatabase): CategoryUsage {
  return {
    module: "import-sessions",
    // The space's own database is entered (row-level security) and nothing is held.
    used: (householdId) => db.inHousehold(householdId, async () => new Set<string>()),
  };
}
