/**
 * Process wiring that main.ts uses and tests can check without starting a process (CICD-06, ADR-0004): the
 * extra pool settings of the flag check and the readiness probe. Outside src/platform, because it wires a
 * module (feature-flags) to the platform.
 */
import {
  createClearDataRecovery,
  dataErasureWorkerQueue,
  pendingClearDataSpaces,
  type ClearDataRunner,
} from "./modules/data-erasure/index.ts";
import type { ErasureLog } from "./platform/adapters/erasure-log/index.ts";
import type pg from "pg";
import type { ModuleDatabase } from "./platform/db/module-db.ts";
import {
  bankDirectory,
  createAccountCandidates,
  createAccountDirectory,
  createAccountList,
  createStartBalances,
  createWalletProvisioner,
  createAccountsHandOffRecovery,
  createAccountsSourceEvents,
  createAccountsWorkerQueue,
  type AccountStatements,
  type ImportedAccountRollback,
} from "./modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "./modules/audit/index.ts";
import {
  createBulkActionsRecovery,
  createBulkActionsServices,
  createBulkActionsWorkerQueue,
  type BulkActionsServices,
} from "./modules/bulk-actions/index.ts";
import {
  categorizationRulePorts,
  categorizationSubscriptions,
  createCategorizationRecovery,
  createCategorizationWorkerQueue,
  createHistoryDerivationCleanup,
  createSpaceLearningSource,
  createCategoryBulkActions,
  createImportCategoryCarry,
  createRefundCategories,
  createTransactionCategoryRead,
  createImportMerchants,
  createTransactionCategories,
} from "./modules/categorization/index.ts";
import { createCategoryDirectory, createFileCategoryCreation } from "./modules/categories/index.ts";
import { FlagStateUnavailable } from "./platform/http/api.ts";
import {
  checkFlagsReady,
  FLAGS_DB_TIMEOUTS,
  FlagStateUnknown,
  type FlagRuntime,
} from "./modules/feature-flags/index.ts";
import {
  createSpaceDayEnds,
  createSpaceTodays,
  SPACE_REPORTING_CURRENCY,
  type HouseholdSpaces,
  type SpaceKeys,
} from "./modules/household/index.ts";
import { createIdentityMaintenance } from "./modules/identity/index.ts";
import {
  createLedger,
  createLedgerIntegrityCheck,
  type LedgerIntegrityAlerts,
} from "./modules/ledger/index.ts";
import {
  createReportsRatesRefresh,
  createReportsRecovery,
  createReportsWorkerQueue,
  reportsSubscriptions,
  type SnapshotSources,
} from "./modules/reports/index.ts";
import { createNetWorthHoldings } from "./modules/accounts/index.ts";
import { createFxRates, createFxReporting } from "./modules/fx-rates/index.ts";
import { Money } from "@willowsum/domain-kernel";
import { createBudgetHandOffRecovery, createBudgetWorkerQueue } from "./modules/budget/index.ts";
import {
  createGoalsHandOffRecovery,
  createGoalsWorkerQueue,
  goalsSubscriptions,
} from "./modules/goals/index.ts";
import {
  createRecurringPaidTransactions,
  createRecurringRecovery,
  createRecurringServices,
  createRecurringWorkerQueue,
  createSettledCharges,
  recurringSubscriptions,
} from "./modules/recurring/index.ts";
import { createDebtPayoffHandOffRecovery, createDebtPayoffWorkerQueue } from "./modules/debt-payoff/index.ts";
import type { FileStorage } from "./modules/file-storage/index.ts";
import {
  createImportSessionsApplyRecovery,
  createHistoryBatchDirectory,
  createHistoryDerivationRows,
  createImportSessionsCleanup,
  createImportSessionsHandOffRecovery,
  createImportSessionsWorkerQueue,
} from "./modules/import-sessions/index.ts";
import {
  createImportRecipesHandOffRecovery,
  createImportRecipesReader,
  createImportRecipesAccountMemory,
  createImportRecipesWorkerQueue,
} from "./modules/import-recipes/index.ts";
import { isolatedStatementParser } from "./modules/file-parsers/index.ts";
import {
  createMerchantDirectory,
  createMerchantsRecovery,
  createMerchantsWorkerQueue,
} from "./modules/merchants/index.ts";
import {
  createLiabilities,
  createLiabilitiesHandOffRecovery,
  createLiabilitiesWorkerQueue,
} from "./modules/liabilities/index.ts";
import {
  createImportCandidates,
  createImportOutsideSum,
  createImportedTransactions,
  createHoldSettlement,
  createTransferCandidates,
  createTransactionLookup,
  createTransactionRuleInputs,
  createOneSidedFlagging,
  createTransactionRuleTags,
  createTransactionOneSidedBulkActions,
  createTransactionPendingPostings,
  createTransactionPairing,
  createTransactionReviewBulkActions,
  createTransactionTagBulkActions,
  createTransactionsHandOffRecovery,
  createTransactionsSourceEvents,
  createTransactionsWorkerQueue,
  createTransactionMergeTransactions,
  createSheetFingerprintAccounts,
  createAccountOperations,
  createReviewRelease,
  createTransactionHistory,
  type EnteredElsewhere,
} from "./modules/transactions/index.ts";
import type { Role } from "./platform/config/config.ts";
import type { ModuleDatabases } from "./platform/db/module-db.ts";
import type { DailyTask } from "./platform/process/daily.ts";
import {
  DEFAULT_CONCURRENCY,
  postgresJobStore,
  purgeQueues,
  type EventSubscription,
  type WorkerQueue,
} from "./platform/queue/index.ts";
import type { ReadinessCheck } from "./platform/process/server.ts";
import { logEvent } from "./platform/telemetry/signals.ts";
import { systemClock } from "./platform/adapters/index.ts";
import {
  createPairBulkActions,
  createPairRelease,
  createRefundPairLookup,
  createTransferProposalSides,
  type PairRelease,
} from "./modules/transfer-matching/index.ts";
import { MATCH_WINDOW_DAYS as DUPLICATE_WINDOW_DAYS } from "./modules/duplicate-matching/index.ts";
import { randomUUID } from "node:crypto";

/**
 * FIN-03@PoC FR 24: module transactions' port `enteredElsewhere` — what a person entered on a transaction that other
 * modules keep and «Об'єднати» cannot carry: the charge it settles (recurring), its refund pair (transfer-matching).
 */
export function personEntriesElsewhere(databases: Pick<ModuleDatabases, "for">): EnteredElsewhere {
  const { inPair } = createRefundPairLookup(databases.for("transfer-matching"));
  return {
    charge: createSettledCharges(databases.for("recurring")),
    refundPair: async (householdId, id) => (await inPair(householdId, [id])).has(id),
  };
}

/**
 * Module transactions' port of an import batch as the API («Застосувати», «Відкотити») and the worker (the daily
 * recovery of an apply or a rollback, the restore of skipped rows) use it: one place, so a port added here — the
 * categories of the rollback, the refund and hold pairs (IMP-16 FR 6), the merge carry — reaches both (a test per
 * process pins it: imp16-rollback-pairs.it.test.ts). `accounts` is the accounts directory unless a test gives its own.
 */
export function importedTransactionsFor(deps: {
  readonly databases: Pick<ModuleDatabases, "for">;
  readonly audit: Pick<AuditLog, "record">;
  readonly now: () => number;
  readonly accounts?: Parameters<typeof createImportedTransactions>[1]["accounts"];
  readonly wallets?: Parameters<typeof createImportedTransactions>[1]["wallets"];
}) {
  return createImportedTransactions(deps.databases.for("transactions"), {
    accounts: deps.accounts ?? createAccountDirectory(deps.databases.for("accounts")),
    // IMP-02 FR 2, AC1: the wallet of a new currency, made by the apply.
    wallets:
      deps.wallets ??
      (deps.accounts
        ? undefined
        : createWalletProvisioner(deps.databases.for("accounts"), { newId: randomUUID })),
    ledger: createLedger(deps.databases.for("ledger")),
    audit: deps.audit,
    newId: randomUUID,
    now: deps.now,
    // #674: the holder of the bank's row — a carry after its batch was rolled back writes nothing.
    merged: createImportCategoryCarry(
      deps.databases.for("categorization"),
      createTransactionLookup(deps.databases.for("transactions")),
    ),
    // IMP-16 FR 4: a category set by hand keeps a transaction of a rolled-back batch.
    categories: createTransactionCategoryRead(deps.databases.for("categorization")),
    // IMP-16 FR 6, IMP-03 FR 10, FR 11: the refund and hold pairs of the rolled-back rows; a failure of the port is
    // logged and healed by the daily recovery (`import-sessions.apply-recovery`).
    pairs: rollbackPairRelease(deps.audit, deps.databases),
  });
}

/**
 * IMP-16@PoC FR 6 with IMP-03@PoC FR 10, FR 11: the rollback of an import batch takes apart the refund and hold pairs of
 * its rolled-back transactions — module transfer-matching's release with the same ports as its «Роз'єднати» routes
 * (the hold's show by module transactions, the refund's category by categorization). The same for the API (main.ts:
 * «Відкотити») and the worker (the daily recovery of a rollback that ended before its pairs).
 */
export function rollbackPairRelease(
  audit: Pick<AuditLog, "record">,
  databases: Pick<ModuleDatabases, "for">,
): PairRelease {
  return createPairRelease({
    db: databases.for("transfer-matching"),
    holds: {
      audit,
      sides: createTransferCandidates(databases.for("transactions")),
      settlement: createHoldSettlement(databases.for("transactions"), {
        accounts: createAccountDirectory(databases.for("accounts")),
        ledger: createLedger(databases.for("ledger")),
        audit,
      }),
    },
    refunds: {
      audit,
      sides: createTransferCandidates(databases.for("transactions")),
      categories: createRefundCategories(
        databases.for("categorization"),
        createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
      ),
    },
  });
}

/**
 * IMP-03@PoC FR 32, FR 33: «Підтвердити» and «Не пара» of «Пари → Пропозиції», with the ports of the single actions. The
 * action writes one group audit entry (module bulk-actions), so the pairs' own entries are not written.
 */
function proposalBulkActions(
  audit: Pick<AuditLog, "record">,
  databases: Pick<ModuleDatabases, "for">,
  clock: { now(): number },
  flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> },
): ReturnType<typeof createPairBulkActions> {
  const grouped: Pick<AuditLog, "record"> = { record: () => Promise.resolve(undefined as never) };
  const accounts = createAccountDirectory(databases.for("accounts"));
  const ledger = createLedger(databases.for("ledger"));
  const fx = createFxRates({ db: databases.for("fx-rates"), now: () => clock.now() });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const sides = createTransferCandidates(databases.for("transactions"));
  const lookup = createRefundPairLookup(databases.for("transfer-matching"));
  const enabled = async (householdId: string, flag: string) =>
    flags !== undefined && (await flags.isEnabled(householdId, flag));
  return createPairBulkActions({
    db: databases.for("transfer-matching"),
    proposals: { candidates: sides, rates, paired: lookup.pairedIds },
    refunds: {
      audit: grouped,
      sides,
      categories: createRefundCategories(
        databases.for("categorization"),
        createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
      ),
    },
    holds: {
      audit: grouped,
      sides,
      settlement: createHoldSettlement(databases.for("transactions"), {
        accounts,
        ledger,
        audit: grouped,
        grouped: true,
      }),
    },
    pairing: createTransactionPairing(databases.for("transactions"), {
      accounts,
      ledger,
      audit,
      newId: randomUUID,
      rates,
      inRefundPair: lookup.inPair,
    }),
    listsPurchases: (householdId) => enabled(householdId, "transactions.obvious-pairs"),
    enabled: (householdId) => enabled(householdId, "transactions.transfers"),
  });
}

/**
 * The bulk actions of the selection panels (DAT-03@PoC FR 2), the same for the API (main.ts) and the worker: each
 * entity's target and each action come from the module that owns the fields, through its public interface.
 * «Змінити категорію» — categorization (BUD-01 b, wave 2 row 20; #272 item 1) on the target «transactions» (module
 * transactions' lookup). «Додати теги» (BUD-13 a, row 21) — transactions on its target «transaction-tags».
 * «Підтвердити категорії» (BUD-12 a, row 24) — transactions on its target «transaction-review».
 */
export function bulkActionsServicesFor(
  audit: Pick<AuditLog, "record">,
  databases: Pick<ModuleDatabases, "for">,
  clock: { now(): number } = systemClock,
  /** The flag runtime: an action behind its own flag (e.g. «Додати теги») is unknown without it. */
  flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> },
): BulkActionsServices {
  const categories = createCategoryBulkActions({
    db: databases.for("categorization"),
    transactions: createTransactionLookup(databases.for("transactions")),
    categories: createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
  });
  // «Додати теги» (BUD-13 a, row 21): module transactions' own field on its own target.
  const tags = createTransactionTagBulkActions({
    db: databases.for("transactions"),
    accounts: createAccountDirectory(databases.for("accounts")),
    newId: randomUUID,
    ...(flags ? { flags } : {}),
  });
  const review = createTransactionReviewBulkActions({
    db: databases.for("transactions"),
    ...(flags ? { flags } : {}),
  });
  // IMP-03@PoC FR 33: «Це переказ» and «Це не переказ» of «Пари → Односторонні».
  const oneSided = createTransactionOneSidedBulkActions(databases.for("transactions"), {
    accounts: createAccountDirectory(databases.for("accounts")),
    ledger: createLedger(databases.for("ledger")),
    audit,
    enabled: async (householdId) =>
      flags !== undefined && (await flags.isEnabled(householdId, "transactions.transfers")),
  });
  const proposals = proposalBulkActions(audit, databases, clock, flags);
  return createBulkActionsServices({
    targets: [
      ...categories.targets,
      ...tags.targets,
      ...review.targets,
      ...oneSided.targets,
      ...proposals.targets,
    ],
    actions: [
      ...categories.actions,
      ...tags.actions,
      ...review.actions,
      ...oneSided.actions,
      ...proposals.actions,
    ],
    audit,
    clock,
    newId: randomUUID,
  });
}

/**
 * ARC-10@accounts FR 2: what the snapshot calculators of module reports read, each from the module that owns it
 * through its public interface — the accounts counted in net worth with their balances (accounts, over the ledger;
 * the same rules as the live summary), the conversion into the reporting currency (fx-rates) and the space's «today»
 * and day end (household). Read only; every call is bound to one space.
 */
export function reportsSnapshotSources(
  databases: Pick<ModuleDatabases, "for">,
  now: () => number = () => systemClock.now(),
  /** FIN-01 FR 26: loans' carried interest, as in the live summary. */
  loanInterest?: Parameters<typeof createNetWorthHoldings>[0]["loanInterest"],
): SnapshotSources {
  const netWorth = createNetWorthHoldings({
    db: databases.for("accounts"),
    ledger: createLedger(databases.for("ledger")),
    ...(loanInterest ? { loanInterest } : {}),
  });
  const fx = createFxReporting({ db: databases.for("fx-rates"), now });
  const todays = createSpaceTodays(databases.for("household"), now);
  const dayEnds = createSpaceDayEnds(databases.for("household"));
  const sums = (amounts: readonly Money[]) =>
    amounts.map((m) => ({ amount: m.toDecimalString(), currency: m.currency }));
  return {
    today: (householdId) => todays.today(householdId),
    dayEnd: (householdId, date) => dayEnds(householdId, date),
    holdings: async (householdId, dates, today) =>
      (await netWorth.at(householdId, dates, today)).map((h) => ({
        date: h.date,
        assets: sums(h.assets),
        liabilities: sums(h.liabilities),
        net: sums(h.net),
      })),
    convert: async (_householdId, amounts, today) => {
      const total = await fx.total(
        amounts.map((a) => ({ amount: Money.of(a.amount, a.currency), date: a.date })),
        undefined,
        { today },
      );
      return {
        currency: total.currency,
        total: total.total === null ? null : total.total.toDecimalString(),
        approximate: total.approximate,
        unavailableCount: total.unavailableCount,
      };
    },
  };
}

/**
 * ARC-10@accounts FR 2: the NBU rates changed, so snapshots that hold a converted amount are stale. A failure never
 * stops the rates refresh: the daily task «reports.rates-recovery» marks them again.
 */
export async function markReportsRatesChanged(refresh: {
  run(computedBefore: Date | null): Promise<number>;
}): Promise<void> {
  try {
    await refresh.run(null);
  } catch (error) {
    logEvent("reports.rates_mark_failed", "warn", {
      "ws.module": "reports",
      "error.type": error instanceof Error ? error.name : "unknown",
    });
  }
}

/**
 * ENG-08@engine FR 16: whether a space's files are read by the new engine (`import.reading-engine`). An unknown flag
 * state is never «the old engine», whose errors are silent: the question fails — an HTTP command answers 503 «retry»,
 * a job is retried by the queue. Without a flag runtime the engine is off.
 */
export function readingEngineFlag(
  flags: Partial<Pick<FlagRuntime, "isEnabledStrict">> | undefined,
): (householdId: string) => Promise<boolean> {
  return async (householdId) => {
    if (!flags?.isEnabledStrict) return false;
    try {
      return await flags.isEnabledStrict(householdId, "import.reading-engine");
    } catch (error) {
      if (error instanceof FlagStateUnknown) throw new FlagStateUnavailable();
      throw error;
    }
  };
}

/**
 * The flag runtime's reload health as log events (ARC-09): `flags.reload_failed` (ERROR, the error class only)
 * when reloads start failing, `flags.reload_recovered` when one succeeds again.
 */
export function flagReloadHealthLog(failure: string | undefined): void {
  if (failure === undefined) logEvent("flags.reload_recovered", "info", { "ws.module": "feature-flags" });
  else logEvent("flags.reload_failed", "error", { "ws.module": "feature-flags", "error.type": failure });
}

/**
 * Pool settings beyond the connection of one module's pool. The feature-flags pool serves the flag check of
 * every request: a statement, a connection and the client's wait end after 5–6 s, so it never hangs.
 */
export function modulePoolOptions(module: string): pg.PoolConfig {
  return module === "feature-flags" ? { ...FLAGS_DB_TIMEOUTS } : {};
}

/**
 * Connections per module pool. The worker holds one connection of a module for each job it runs (the handler and the
 * job's `done` share one transaction) and needs one more for the next pass's dispatch and claim, so its pools get
 * `DEFAULT_CONCURRENCY + 1`; with fewer, a fourth job of one module waits for a connection and the serial pass behind
 * it stalls the whole worker (review of #174, N1). The other roles keep the default of `ModuleDatabases` (3).
 */
export function modulePoolSize(role: Role, concurrency: number = DEFAULT_CONCURRENCY): number | undefined {
  return role === "worker" ? concurrency + 1 : undefined;
}

/**
 * #494: one space's share of each module pool (`ModuleDatabases.spaceShare`) when `WS_DB_SPACE_SHARE` is unset. The api
 * and the scheduler keep the default (pool − 1: one connection stays for the other spaces' requests). The worker's
 * whole pool: its extra connection is the next pass's dispatch and claim, which runs for the same space as the jobs it
 * runs, so a share of `DEFAULT_CONCURRENCY` would stall the worker of a single space; the queue, not the pool, takes
 * the spaces in turn there.
 */
export function moduleSpaceShare(
  role: Role,
  configured?: number,
  concurrency: number = DEFAULT_CONCURRENCY,
): number | undefined {
  return configured ?? (role === "worker" ? modulePoolSize(role, concurrency) : undefined);
}

/** The binding pool (`ws_context`) runs before every module transaction, the flag reloads included: same limits. */
export function contextPoolOptions(): pg.PoolConfig {
  return { ...FLAGS_DB_TIMEOUTS };
}

/**
 * The readiness probe (ARC-02 FR 4): the schema is at least this code's version; for the api role the flags
 * are fresh too (CICD-06: before they load, or once they are 60 s old, every module answers 503).
 */
export function readinessCheck(deps: {
  readonly role: Role;
  /** How many migrations this code ships that the database lacks. */
  readonly pendingMigrations: () => Promise<number>;
  readonly flags: Pick<FlagRuntime, "loaded" | "fresh" | "refresh">;
}): ReadinessCheck {
  return async () => {
    if ((await deps.pendingMigrations()) > 0) return { ready: false, reason: "schema-behind" };
    if (deps.role === "api") {
      const reason = await checkFlagsReady(deps.flags);
      if (reason !== "ok") return { ready: false, reason };
    }
    return { ready: true };
  };
}

/**
 * The spaces the worker visits (NFR-12 / ACC-07): every space and, when a «clear all data» runner is wired, the spaces of
 * pending requests, whose record goes during the run. The erasure log never stops the worker: a log that fails leaves
 * those spaces waiting, and every other space is still served. With `refreshMs` the log is read at most that often (the
 * live log is in Object Storage); the spaces that still have their record are served at once either way.
 */
export function workerHouseholds(
  spaceIds: () => Promise<readonly string[]>,
  clearDataLog?: ErasureLog,
  options: { readonly refreshMs?: number; readonly now?: () => number } = {},
): () => Promise<string[]> {
  const now = options.now ?? Date.now;
  let read: { readonly at: number; readonly spaces: readonly string[] } | undefined;
  return async () => {
    const ids = await spaceIds();
    if (!clearDataLog) return [...ids];
    // Never rejects: an unreadable log gives no spaces and logs data_erasure.log_unavailable itself.
    if (read === undefined || now() - read.at >= (options.refreshMs ?? 0))
      read = { at: now(), spaces: await pendingClearDataSpaces(clearDataLog) };
    return [...new Set([...ids, ...read.spaces])];
  };
}

/**
 * The scheduler role's daily tasks (ADR-0010), in the order they run. NFR-12@PoC: the automatic deletions of a
 * person's data are identity's removal of unconfirmed accounts 30 days after their latest sign-up and, with `files`,
 * the removal of unapplied import batches with their originals 30 days after their last action (IMP-01 FR 20, IMP-19
 * FR 6, which the requirement sets); no other task here deletes the data of an account or a space (the queue's retention cleanup deletes only the queue's working
 * copies — events already handed over and finished jobs — never the records they report). `now` is the clock of the tasks that judge rows by age (tests
 * pass their own; main.ts the wall clock). `alertMail` is the mail adapter and the product owner's address for the
 * integrity letter (FIN-04 FR 10); without it a discrepancy is an «error» event that no letter could go out.
 * `spaceKeys` adds the rewrap of the keys of spaces after a master key rotation (ARC-06 FR 3; ADR-0012); it changes
 * only the wrap of a key, never the data of a space (main.ts always passes it). `files` (file-storage) adds the cleanup
 * of import batches; main.ts passes it when the process has the storage.
 */
export function schedulerDailyTasks(deps: {
  readonly databases: Pick<ModuleDatabases, "for">;
  readonly audit: Pick<AuditLog, "recordPlatform" | "record">;
  readonly spaces: Pick<HouseholdSpaces, "spaceIds" | "membershipOf"> &
    /** Without it (tests of other modules) every account has the default idle timeout. */
    Partial<Pick<HouseholdSpaces, "idleTimeoutMinutes">>;
  readonly now?: () => number;
  readonly alertMail?: LedgerIntegrityAlerts["alertMail"];
  readonly spaceKeys?: Pick<SpaceKeys, "rewrapAll">;
  readonly files?: Pick<FileStorage, "store" | "receive" | "remove" | "link" | "open">;
  /** The erasure log: the spaces of pending «clear all data» requests, whose dead jobs the daily task puts back. */
  readonly erasureLog?: ErasureLog;
  /** G4 (IMP-16@main-flows FR 3, issue #1653): module accounts' and categories' steps for the import recovery below. */
  readonly importCleanup?: NonNullable<Parameters<typeof createImportSessionsApplyRecovery>[0]["cleanup"]>;
}): DailyTask[] {
  const now = deps.now ?? Date.now;
  const maintenance = createIdentityMaintenance({
    db: deps.databases.for("identity"),
    audit: deps.audit,
    // ACC-04: a lapsed session the task ends is written to its space's sign-in journal.
    spaces: {
      membershipOf: (accountId) => deps.spaces.membershipOf(accountId),
      idleTimeoutMinutes: async (accountId) => (await deps.spaces.idleTimeoutMinutes?.(accountId)) ?? null,
    },
    ...(deps.now ? { now: deps.now } : {}),
  });
  // FIN-04 FR 9, FR 10: the ledger's daily integrity check over every space (a failure is an «error» log event) and
  // one letter to the product owner per discrepancy period; without a recipient, an «error» event instead.
  const ledgerCheck = createLedgerIntegrityCheck(
    deps.databases.for("ledger"),
    () => deps.spaces.spaceIds(),
    undefined,
    undefined,
    deps.alertMail ? { alertMail: deps.alertMail } : {},
    // ARC-11@accounts FR 23: every source record has its entry, no source event is stuck (read only).
    [
      createAccountsSourceEvents(deps.databases.for("accounts")),
      createTransactionsSourceEvents(deps.databases.for("transactions")),
    ],
  );
  const handOffRecovery = createAccountsHandOffRecovery(deps.databases.for("accounts"), () =>
    deps.spaces.spaceIds(),
  );
  const transactionsRecovery = createTransactionsHandOffRecovery(
    deps.databases.for("transactions"),
    () => deps.spaces.spaceIds(),
    now,
  );
  const bulkActionsRecovery = createBulkActionsRecovery(deps.databases.for("bulk-actions"), () =>
    deps.spaces.spaceIds(),
  );
  const categorizationRecovery = createCategorizationRecovery(deps.databases.for("categorization"), () =>
    deps.spaces.spaceIds(),
  );
  const liabilitiesRecovery = createLiabilitiesHandOffRecovery(deps.databases.for("liabilities"), () =>
    deps.spaces.spaceIds(),
  );
  const goalsRecovery = createGoalsHandOffRecovery(deps.databases.for("goals"), () => deps.spaces.spaceIds());
  const budgetRecovery = createBudgetHandOffRecovery(deps.databases.for("budget"), () =>
    deps.spaces.spaceIds(),
  );
  const recurringRecovery = createRecurringRecovery(deps.databases.for("recurring"), () =>
    deps.spaces.spaceIds(),
  );
  const debtPayoffRecovery = createDebtPayoffHandOffRecovery(deps.databases.for("debt-payoff"), () =>
    deps.spaces.spaceIds(),
  );
  const importRecovery = createImportSessionsHandOffRecovery(deps.databases.for("import-sessions"), () =>
    deps.spaces.spaceIds(),
  );
  const recipesRecovery = createImportRecipesHandOffRecovery(deps.databases.for("import-recipes"), () =>
    deps.spaces.spaceIds(),
  );
  const reportsRecovery = createReportsRecovery(deps.databases.for("reports"), () => deps.spaces.spaceIds());
  const reportsRates = createReportsRatesRefresh(
    deps.databases.for("reports"),
    () => deps.spaces.spaceIds(),
    () => new Date(now()),
  );
  const fxRates = createFxRates({ db: deps.databases.for("fx-rates"), now });
  const merchantsRecovery = createMerchantsRecovery(deps.databases.for("merchants"), () =>
    deps.spaces.spaceIds(),
  );
  const tasks: DailyTask[] = [
    { name: "identity.daily-cleanup", run: () => maintenance.dailyCleanup() },
    ...(deps.erasureLog
      ? [
          {
            name: "data-erasure.clear-recovery",
            run: async () => {
              const requeued = await createClearDataRecovery(
                deps.databases.for("data-erasure"),
                deps.erasureLog!,
              ).run();
              if (requeued > 0)
                logEvent("data_erasure.jobs_requeued", "warn", { "ws.module": "data-erasure" });
            },
          },
        ]
      : []),
    { name: "ledger.integrity-check", run: async () => void (await ledgerCheck.run()) },
    // ARC-04 FR 2–4 (ADR-0015): a hand-off the worker gave up on goes back to the accounts queue — before the
    // retention cleanup below, which would otherwise delete it after 30 days with the only copy of what it carries.
    {
      name: "accounts.hand-off-recovery",
      run: async () => {
        const requeued = await handOffRecovery.run();
        if (requeued > 0) logEvent("accounts.hand_off_requeued", "warn", { "ws.module": "accounts" });
      },
    },
    // The same for the transactions queue (ARC-04, ADR-0015): a transaction's journal event and audit entry.
    {
      name: "transactions.hand-off-recovery",
      run: async () => {
        const requeued = await transactionsRecovery.run();
        if (requeued > 0) logEvent("transactions.hand_off_requeued", "warn", { "ws.module": "transactions" });
      },
    },
    // The same for the bulk-actions queue (ARC-04 FR 4; DAT-03 FR 6, FR 9, FR 11): a part of a run, an undo, a group
    // audit entry. A part tried again from its first attempt goes on where the run stopped.
    {
      name: "bulk-actions.recovery",
      run: async () => {
        const requeued = await bulkActionsRecovery.run();
        if (requeued > 0) logEvent("bulk_actions.jobs_requeued", "warn", { "ws.module": "bulk-actions" });
      },
    },
    // The same for the categorization queue (ARC-04, ADR-0015; #249): the audit entry of a transaction's category and
    // «Категорію об'єднано» (BUD-01 FR 8).
    {
      name: "categorization.recovery",
      run: async () => {
        const requeued = await categorizationRecovery.run();
        if (requeued > 0) logEvent("categorization.jobs_requeued", "warn", { "ws.module": "categorization" });
      },
    },
    // BUD-21 FR 24 (row 235): the derivations of history files no longer stored go with their suggestions.
    {
      name: "categorization.history-cleanup",
      run: async () => {
        const forgotten = await createHistoryDerivationCleanup({
          db: deps.databases.for("categorization"),
          source: createHistoryBatchDirectory(deps.databases.for("import-sessions")),
          households: () => deps.spaces.spaceIds(),
        }).run();
        // A count only: never a space or a batch.
        if (forgotten > 0)
          logEvent("categorization.history_derivations_cleaned", "info", { "ws.module": "categorization" });
      },
    },
    // The same for the liabilities queue (ARC-04, ADR-0015): a liability's audit entry.
    {
      name: "liabilities.hand-off-recovery",
      run: async () => {
        const requeued = await liabilitiesRecovery.run();
        if (requeued > 0) logEvent("liabilities.hand_off_requeued", "warn", { "ws.module": "liabilities" });
      },
    },
    // The same for the goals queue (ARC-04, ADR-0015, #249): a goal's or a contribution's audit entry.
    {
      name: "goals.hand-off-recovery",
      run: async () => {
        const requeued = await goalsRecovery.run();
        if (requeued > 0) logEvent("goals.hand_off_requeued", "warn", { "ws.module": "goals" });
      },
    },
    // The same for the budget queue (ARC-04, ADR-0015, #249): the audit entry of a budget, a limit, a budget account.
    {
      name: "budget.hand-off-recovery",
      run: async () => {
        const requeued = await budgetRecovery.run();
        if (requeued > 0) logEvent("budget.hand_off_requeued", "warn", { "ws.module": "budget" });
      },
    },
    // The same for the debt-payoff queue (ARC-04, ADR-0015, #249): a saved or deleted plan's audit entry.
    {
      name: "debt-payoff.hand-off-recovery",
      run: async () => {
        const requeued = await debtPayoffRecovery.run();
        if (requeued > 0) logEvent("debt_payoff.hand_off_requeued", "warn", { "ws.module": "debt-payoff" });
      },
    },
    // The same for the merchants queue (ARC-04, ADR-0015, #249): the audit entry of a rename, a merge, «Роз'єднати».
    {
      name: "merchants.recovery",
      run: async () => {
        const requeued = await merchantsRecovery.run();
        if (requeued > 0) logEvent("merchants.jobs_requeued", "warn", { "ws.module": "merchants" });
      },
    },
    // The same for the recurring queue (ARC-04, ADR-0015, #249): a payment's or a rejection's audit entry and the
    // category merges (BUD-07, BUD-01 FR 8).
    {
      name: "recurring.hand-off-recovery",
      run: async () => {
        const requeued = await recurringRecovery.run();
        if (requeued > 0) logEvent("recurring.hand_off_requeued", "warn", { "ws.module": "recurring" });
      },
    },
    // The same for the reports queue (ARC-10 FR 2): a refresh the worker gave up on goes back, so a snapshot never
    // stays stale without a job; the worker's dead-letter event came first.
    {
      name: "reports.refresh-recovery",
      run: async () => {
        const requeued = await reportsRecovery.run();
        if (requeued > 0) logEvent("reports.jobs_requeued", "warn", { "ws.module": "reports" });
      },
    },
    // The catch-up of the reports' rate mark (ARC-10@accounts FR 2): a snapshot computed before the last successful
    // rates update is stale.
    {
      name: "reports.rates-recovery",
      run: async () => {
        const { updatedAt } = await fxRates.freshness();
        if (updatedAt !== null) await reportsRates.run(new Date(updatedAt));
      },
    },
    // The same for the import-sessions queue (ARC-04, ADR-0015, #249): the audit entries of import batches (IMP-01 FR 21).
    {
      name: "import-sessions.hand-off-recovery",
      run: async () => {
        const requeued = await importRecovery.run();
        if (requeued > 0)
          logEvent("import_sessions.hand_off_requeued", "warn", { "ws.module": "import-sessions" });
      },
    },
    // IMP-01 FR 11 (#654): an apply stuck «in progress» after a crash, never retried — finished with its written rows'
    // counts, or given up with the batch back in its state (module transactions settles it under the import lock).
    {
      name: "import-sessions.apply-recovery",
      run: async () => {
        const settled = await createImportSessionsApplyRecovery({
          db: deps.databases.for("import-sessions"),
          transactions: importedTransactionsFor({ databases: deps.databases, audit: deps.audit, now }),
          ...(deps.importCleanup ? { cleanup: deps.importCleanup } : {}),
          audit: deps.audit,
          households: () => deps.spaces.spaceIds(),
          now,
          newId: randomUUID,
        }).run();
        // A count only: never a space or a batch.
        if (settled > 0)
          logEvent("import_sessions.applies_recovered", "warn", { "ws.module": "import-sessions" });
      },
    },
    // The same for the import-recipes queue (ARC-04, ADR-0015, #249): the audit entries of saved and deleted recipes.
    {
      name: "import-recipes.hand-off-recovery",
      run: async () => {
        const requeued = await recipesRecovery.run();
        if (requeued > 0)
          logEvent("import_recipes.hand_off_requeued", "warn", { "ws.module": "import-recipes" });
      },
    },
    // ARC-04 retention: dispatched events and finished jobs of every queue (platform/queue/retention.ts). Only the
    // queue's working copies go; the changes they report stay in the modules' own tables.
    {
      name: "queue.retention-cleanup",
      run: () =>
        purgeQueues({
          stores: workerQueues(deps.databases).queues.map((q) => q.store),
          households: () => deps.spaces.spaceIds(),
          now,
        }),
    },
  ];
  const files = deps.files;
  if (files)
    tasks.push({
      name: "import-sessions.cleanup",
      run: async () => {
        const deleted = await createImportSessionsCleanup({
          db: deps.databases.for("import-sessions"),
          files,
          audit: deps.audit,
          households: () => deps.spaces.spaceIds(),
          now,
          newId: randomUUID,
        }).run();
        // A count only: never a space, a batch or a file.
        if (deleted > 0)
          logEvent("import_sessions.batches_cleaned", "info", { "ws.module": "import-sessions" });
      },
    });
  const spaceKeys = deps.spaceKeys;
  if (spaceKeys)
    tasks.push({
      name: "household.space-keys",
      run: async () => {
        const result = await spaceKeys.rewrapAll();
        // Counts only: never a space's id, a key or its wrap.
        if (result.failed > 0)
          logEvent("household.space_keys_failed", "error", {
            "ws.module": "household",
            "ws.household.spaces": result.failed,
          });
      },
    });
  return tasks;
}

/**
 * BUD-12 (owner, 2027-01-01): module transactions' release of a row with a reliable category from «До розбору», with
 * what judges «велика витрата» — rates (fx-rates), regular payments (recurring) and proposed transfers.
 */
function reviewRelease(databases: Pick<ModuleDatabases, "for">, audit: AuditLog) {
  const now = () => systemClock.now();
  const todays = createSpaceTodays(databases.for("household"), now);
  const fx = createFxReporting({ db: databases.for("fx-rates"), now });
  const fxRates = createFxRates({ db: databases.for("fx-rates"), now });
  const recurring = createRecurringServices({
    history: createTransactionHistory(databases.for("transactions")),
    merchants: createMerchantDirectory(databases.for("merchants")),
    accounts: createAccountDirectory(databases.for("accounts")),
    categories: createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
    transactionCategories: createTransactionCategories(databases.for("categorization")),
    fx,
    spaceToday: todays,
    audit,
    clock: systemClock,
    newId: randomUUID,
  });
  const regular = createRecurringPaidTransactions(databases.for("recurring"), recurring);
  const proposals = createTransferProposalSides({
    paired: createRefundPairLookup(databases.for("transfer-matching")).pairedIds,
    candidates: createTransferCandidates(databases.for("transactions")),
    rates: (requests) => fxRates.rates(requests),
  });
  return createReviewRelease(databases.for("transactions"), {
    today: (householdId) => todays.today(householdId),
    convert: async (amounts) =>
      (
        await fx.total(
          amounts.map(({ amount, date }) => ({ amount, date })),
          SPACE_REPORTING_CURRENCY,
        )
      ).items.map((item) => (item.kind === "rate-unavailable" ? null : item.value)),
    regularPaid: (householdId) => regular.paid(householdId),
    possibleSides: (householdId, ids) => proposals.possibleSides(householdId, ids),
    proposedSides: (householdId, ids) => proposals.proposedSides(householdId, ids),
    duplicateWindowDays: DUPLICATE_WINDOW_DAYS,
  });
}

/**
 * The worker role's queues (ARC-04): each module that publishes events or runs jobs adds its store
 * (`postgresJobStore(databases.for(<module>))`) and handlers here, and each consumer of an event its subscription.
 * The scheduler's retention cleanup goes over the same stores. `ledger` publishes «проводку записано» (ARC-11); goals
 * consumes it (BUD-05 AC5: a reversed transaction event cancels the spends made on it). `accounts`
 * runs its hand-off jobs (ARC-04 FR 2, #210): the ledger accounts and opening balances, the liability and the audit
 * entries of a create or a kind change, after the accounts transaction committed. `transactions` runs its hand-off jobs
 * the same way (ADR-0015): a transaction's journal event made to match its row, and its audit entry. `liabilities` runs
 * the audit entries of a registered liability and of a kind change, after the liabilities transaction committed.
 */
export function workerQueues(
  databases: Pick<ModuleDatabases, "for">,
  /** The flag runtime: the rules of a new transaction (BUD-14) are off without it. */
  flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> } & Partial<
    Pick<FlagRuntime, "isEnabledStrict">
  >,
  /**
   * The parse step of import batches (IMP-01 FR 5): the originals and the space's key. Without them (a role with no
   * file storage) no parse job is taken; they wait in the queue.
   */
  importParse?: {
    readonly files: Pick<FileStorage, "read">;
    readonly keys: Pick<SpaceKeys, "fieldOpener" | "sealBytes" | "openBytes">;
  },
  /**
   * IMP-17 FR 3, FR 4: module accounts' `AccountStatements`, for the balance step of applied import batches and its give-back
   * after a rollback (`import-sessions.statement-balance`). Without it no such job is taken; it waits in the queue.
   */
  statements?: AccountStatements,
  /** NFR-12 / ACC-07: runs a «clear all data» request. Without it no such job is taken; it waits in the queue. */
  clearData?: ClearDataRunner,
  /** #1814: module accounts' `removeImportedWallet`, to take back a wallet the restore of skipped rows made when its write failed. */
  importedAccounts?: Pick<ImportedAccountRollback, "removeImportedWallet">,
  /** FIN-01 FR 26: loans' carried interest in the reports' net worth snapshots, as in the live summary. */
  loanInterest?: Parameters<typeof createNetWorthHoldings>[0]["loanInterest"],
  /** BUD-14@main-flows FR 11: the directory of the base of places (`WS_PLACES_DIR`). */
  placesDir?: string,
  /** IMP-08@main-flows FR 8 (issue #2687): the balances an import's apply could not set, set once the journal can. */
  openingAccounts?: NonNullable<Parameters<typeof createImportSessionsWorkerQueue>[5]>["accounts"],
): {
  readonly queues: readonly WorkerQueue[];
  readonly subscriptions: readonly EventSubscription[];
} {
  const audit = createAuditLog(databases.for("audit"));
  const ledger = createLedger(databases.for("ledger"));
  const importParser = isolatedStatementParser();
  return {
    queues: [
      { store: postgresJobStore(databases.for("ledger")), handlers: [] },
      createAccountsWorkerQueue(databases.for("accounts"), {
        ledger,
        liabilities: createLiabilities(databases.for("liabilities"), audit),
        spaceToday: createSpaceTodays(databases.for("household"), () => systemClock.now()),
        audit,
        // FIN-12 FR 12: a merge's hand-off moves the merged account's transactions (module transactions).
        mergeTransactions: [
          createTransactionMergeTransactions(databases.for("transactions"), {
            accounts: createAccountDirectory(databases.for("accounts")),
            ledger,
            audit,
          }),
        ],
      }),
      // `categories` publishes «категорію об'єднано» (BUD-01 FR 8); categorization and recurring consume it
      // (below), budget subscribes in the part that brings it.
      { store: postgresJobStore(databases.for("categories")), handlers: [] },
      // #2212: «пари повернень і холдів змінились»; the module publishes and runs no jobs.
      { store: postgresJobStore(databases.for("transfer-matching")), handlers: [] },
      // BUD-01 b: the audit entries of a transaction's category and the merges of categories (ADR-0015).
      createCategorizationWorkerQueue(
        databases.for("categorization"),
        audit,
        createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
        categorizationRulePorts({
          accounts: createAccountDirectory(databases.for("accounts")),
          merchants: createMerchantDirectory(databases.for("merchants")),
          inputs: createTransactionRuleInputs(databases.for("transactions")),
          ...(placesDir !== undefined ? { placesDir } : {}),
          // BUD-14 b2: the tags action of the rules, on new transactions and in background runs.
          tags: createTransactionRuleTags({
            db: databases.for("transactions"),
            accounts: createAccountDirectory(databases.for("accounts")),
            newId: randomUUID,
            ...(flags ? { flags } : {}),
          }),
          // BUD-21 d: a rule «категорія „Переказ“» flags a new transaction as a one-sided transfer on «Пари»
          // (module transactions), never a category nor a transfer; with either release flag off — nothing.
          transfers: {
            flagging: createOneSidedFlagging(databases.for("transactions"), {
              accounts: createAccountDirectory(databases.for("accounts")),
              ledger,
              audit,
              categorizedByHand: (householdId, ids) =>
                createTransactionCategories(databases.for("categorization")).categorizedByHand(
                  householdId,
                  ids,
                ),
            }),
            enabled: async (householdId) =>
              flags !== undefined &&
              (await flags.isEnabled(householdId, "categorization.history-rules")) &&
              (await flags.isEnabled(householdId, "transactions.transfers")),
          },
        }),
        flags,
        undefined,
        // BUD-21 c: the background derivation of rules reads the confirmed history file's rows (import-sessions).
        importParse
          ? {
              // BUD-21@main-flows FR 5: the rules learn from the whole space's history, not one file.
              source: createSpaceLearningSource(
                createHistoryDerivationRows({
                  db: databases.for("import-sessions"),
                  keys: importParse.keys,
                  accounts: createAccountDirectory(databases.for("accounts")),
                }),
                {
                  db: databases.for("categorization"),
                  inputs: createTransactionRuleInputs(databases.for("transactions")),
                },
              ),
              newId: randomUUID,
              // BUD-21 d: the file's transfer rows take «Переказ» of the space (module categories).
              transfers: createCategoryDirectory({
                db: databases.for("categories"),
                audit,
                newId: randomUUID,
              }),
            }
          : undefined,
        // #674: the job of «Злито з імпортом» carries nothing onto a row whose batch was rolled back.
        createTransactionLookup(databases.for("transactions")),
        reviewRelease(databases, audit),
      ),
      createTransactionsWorkerQueue(databases.for("transactions"), {
        accounts: createAccountDirectory(databases.for("accounts")),
        ledger,
        audit,
      }),
      // DAT-03: the parts of background bulk actions, undos and their group audit entries (ARC-04).
      createBulkActionsWorkerQueue(databases.for("bulk-actions"), bulkActionsServicesFor(audit, databases)),
      createLiabilitiesWorkerQueue(databases.for("liabilities"), audit),
      // BUD-05: the audit entries of goals, contributions and spends, after the goals transaction committed (ADR-0015),
      // and the ledger's reversals of spent transactions (AC5).
      createGoalsWorkerQueue(databases.for("goals"), audit, ledger),
      // BUD-19 a: the audit entries of saved and deleted debt payoff plans (ADR-0015).
      createDebtPayoffWorkerQueue(databases.for("debt-payoff"), audit),
      // BUD-14 a: the audit entries of merchants' renames, merges and «Роз'єднати» (ADR-0015).
      createMerchantsWorkerQueue(databases.for("merchants"), audit),
      // BUD-02 a: the audit entries of the budget, its limits and its accounts (ADR-0015).
      createBudgetWorkerQueue(databases.for("budget"), audit),
      // BUD-07 a: the audit entries of regular payments and rejected proposals (ADR-0015), and the category merges.
      createRecurringWorkerQueue(databases.for("recurring"), audit),
      // ARC-10@accounts FR 2: the snapshots of summaries, marked stale by the ledger's events, recomputed within 5 minutes.
      createReportsWorkerQueue(
        databases.for("reports"),
        reportsSnapshotSources(databases, undefined, loanInterest),
      ),
      // IMP-01 b: the audit entries of import batches (ADR-0015); the parse of their files (heavy jobs).
      // BUD-21 a: the read of history files.
      createImportSessionsWorkerQueue(
        databases.for("import-sessions"),
        audit,
        importParse
          ? {
              modules: {
                files: importParse.files,
                keys: importParse.keys,
                recipes: createImportRecipesReader(databases.for("import-recipes")),
                accounts: createAccountDirectory(databases.for("accounts")),
                banks: bankDirectory,
                candidates: createAccountCandidates(databases.for("accounts")),
                // IMP-08@main-flows FR 7: which accounts already hold the file's operations.
                operations: createAccountOperations(databases.for("transactions")),
                // IMP-04@main-flows FR 3: a re-imported table's accounts — those its rows went to last time.
                sheetAccounts: createSheetFingerprintAccounts(databases.for("transactions")),
                // IMP-02@import FR 9, FR 10: local names and withdrawn codes only where the space's flag is on.
                ...(flags
                  ? {
                      legacyCurrencies: (householdId: string) =>
                        flags.isEnabled(householdId, "import.legacy-currencies"),
                    }
                  : {}),
                // One parser per worker: its own limit of parse workers at a time on top of the heavy-job limit;
                // a history file's read (BUD-21 a) takes the same turns.
                // ENG-08@engine FR 16: per space; an unknown state retries the job.
                newEngine: readingEngineFlag(flags),
                // ENG-09@engine FR 9: the account's operations the hints are compared with.
                accountOperations: createImportCandidates(databases.for("transactions")),
                // ENG-09@engine FR 3: hints for the open fields, read only where the new engine is on.
                accountMemory: createImportRecipesAccountMemory({
                  db: databases.for("import-recipes"),
                  keys: importParse.keys,
                  audit,
                  clock: systemClock,
                  newId: randomUUID,
                }),
                rates: (requests) =>
                  createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(
                    requests,
                  ),
                startBalances: createStartBalances(databases.for("accounts"), ledger, [
                  createTransactionPendingPostings(databases.for("transactions"), {
                    accounts: createAccountDirectory(databases.for("accounts")),
                    ledger,
                    audit,
                  }),
                ]),
                readEngine: (bytes, input, answers, budget) =>
                  importParser.readEngine(() => Promise.resolve(bytes), input, answers, budget),
                parser: importParser,
                history: importParser,
              },
              now: () => systemClock.now(),
              newId: randomUUID,
            }
          : undefined,
        // IMP-16 FR 7: the rows a later batch skipped as duplicates are written after the rollback of the batch.
        importParse
          ? {
              keys: importParse.keys,
              // IMP-01@engine FR 3: off until the new engine has its flag, as the apply's (main.ts).
              pendingOutsideBalance: () => Promise.resolve(false),
              transactions: importedTransactionsFor({
                databases,
                audit,
                now: () => systemClock.now(),
              }),
              // #1802: the wallets an account has now, to make again one the cancelled batch added.
              accounts: {
                walletCurrencies: async (householdId, accountId) => {
                  const account = await createAccountDirectory(databases.for("accounts")).postingAccount(
                    householdId,
                    accountId,
                  );
                  return account === null ? null : account.subaccounts.map((s) => s.currency);
                },
                ...(importedAccounts ? { removeImportedWallet: importedAccounts.removeImportedWallet } : {}),
              },
              // BUD-14@PoC FR 19: the restored rows get the merchant of their description, as the apply's (main.ts).
              merchants: createImportMerchants(createMerchantDirectory(databases.for("merchants"))),
              // #1724: the categories the file's labels name, checked before the restored rows get them.
              categories: createFileCategoryCreation({
                db: databases.for("categories"),
                audit,
                newId: randomUUID,
              }),
              now: () => systemClock.now(),
              newId: randomUUID,
            }
          : undefined,
        statements
          ? {
              accounts: statements,
              newId: randomUUID,
              outsideSum: createImportOutsideSum(databases.for("transactions")),
            }
          : undefined,
        openingAccounts
          ? { accounts: openingAccounts, now: () => systemClock.now(), newId: randomUUID }
          : undefined,
      ),
      // IMP-06 a: the audit entries of saved and deleted parsing recipes (ADR-0015).
      createImportRecipesWorkerQueue(databases.for("import-recipes"), audit),
      // NFR-12 / ACC-07: «clear all data» of a space, a heavy job; the runner holds the erasure logins for its length.
      dataErasureWorkerQueue(databases.for("data-erasure"), clearData),
    ],
    subscriptions: [
      ...categorizationSubscriptions,
      ...goalsSubscriptions,
      ...recurringSubscriptions,
      ...reportsSubscriptions,
    ],
  };
}

/**
 * Which of these accounts of the space are credit cards (accounts' kind), for transfer-matching's `cards` ports.
 * NFR-04@accounts FR 1: one read of the space's accounts, whatever their number; only an id that list leaves out (an
 * account merged into another, or removed with its import) is asked on its own.
 */
export function createCardAccounts(
  accountsDb: ModuleDatabase,
): (householdId: string, accountIds: readonly string[]) => Promise<ReadonlySet<string>> {
  return async (householdId, accountIds) => {
    const cards = new Set<string>();
    if (accountIds.length === 0) return cards;
    const listed = await createAccountList(accountsDb).accounts(householdId);
    const kinds = new Map(listed.map((a) => [a.accountId, a.kind]));
    const directory = createAccountDirectory(accountsDb);
    for (const id of accountIds) {
      const kind = kinds.get(id) ?? (await directory.postingAccount(householdId, id))?.kind;
      if (kind === "credit-card") cards.add(id);
    }
    return cards;
  };
}
