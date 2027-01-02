// Public interface of the categorization module (ARC-01 FR 2). Other modules import only this file.
import { placesReader } from "./adapters/places.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { EventSubscription, WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import type { BulkActionHandler, BulkTarget } from "../bulk-actions/index.ts";
import { categoryMerged, type CategoryDirectory, type CategoryUsage } from "../categories/index.ts";
import type { AccountDirectory } from "../accounts/index.ts";
import type { MerchantDirectory } from "../merchants/index.ts";
import { categoriesChanged } from "./events.ts";
import { createImportMerchantsFor, type ImportMerchants } from "./application/import-merchants.ts";
import {
  transactionCreated,
  transactionImportMerged,
  transactionImportUnmerged,
  type CategoryTransactions,
  type OneSidedFlagging,
  type TransactionImportMerged,
  type TransactionLookup,
  type TransactionRuleInputs,
  type TransactionRuleTags,
} from "../transactions/index.ts";
import {
  AUDIT_JOB,
  CATEGORY_MERGED_JOB,
  derivationFailed,
  derivationsRun,
  HISTORY_DERIVATION_JOB,
  presentRun,
  RULE_RUN_PART_JOB,
  startAndDerive,
  categorizationAudit,
  newTransactionsQueued,
  categorizationRoutes,
  categorizationTx,
  categorizationWorkerQueue,
  carryUnlessRolledBack,
  eraseHouseholdCategorization,
  HAND_OFF_JOB,
  IMPORT_MERGED_JOB,
  IMPORT_UNMERGED_JOB,
  requeueDeadJobsOf,
  setCategoryAction,
  TRANSACTION_CREATED_JOB,
  transactionsCategoryTarget,
  transactionsWithAnyCategory,
  transactionsWithCategories,
  systemCategoriesOf,
  transferCategoryOf,
  ruleCount,
  spaceHistoryIds,
  type HistoryPorts,
} from "./adapters/index.ts";
import {
  carryImportMerged,
  carryRefundCategory,
  restoreRefundCategory,
  type RefundCategoryCarry,
  categoriesInUse,
  countWithCategory,
  forgetGoneBatches,
  spaceLearningRows,
  withSpaceLearningSet,
  type HistorySourceRow,
  type SpaceHistoryPorts,
  type HistoryRowsSource,
  type ReviewReleasePort,
  type RuleDeps,
} from "./application/index.ts";

export { categoriesChanged };

export const categorizationModule = defineModule({
  name: "categorization",
  publishes: [categoriesChanged],
  consumes: [categoryMerged, transactionCreated, transactionImportMerged, transactionImportUnmerged],
  routes: categorizationRoutes,
});

export { createCategorizationServices, type CategorizationServices } from "./adapters/index.ts";
export { SET_CATEGORY_ACTION, TRANSACTIONS_ENTITY } from "./adapters/index.ts";
import { MAIN_FLOWS_UNCERTAIN_FROM_PERCENT } from "./domain/index.ts";
export { CATEGORY_SOURCES, pickCategory, proposalApplies, RULES_MAX } from "./domain/index.ts";
export { RULE_SCAN_MAX } from "./adapters/index.ts";
export type { CategorySource, TransactionCategory } from "./domain/index.ts";

/**
 * The categorization queue's jobs (ARC-04): the audit hand-off of a change, «Категорію об'єднано» (BUD-01 FR 8), the
 * rules of a new transaction and the audit entries of the rules (BUD-14 FR 8), the category of a merge on import
 * (IMP-04 FR 5).
 */
export {
  AUDIT_JOB,
  CATEGORY_MERGED_JOB,
  HAND_OFF_JOB,
  HISTORY_DERIVATION_JOB,
  IMPORT_MERGED_JOB,
  IMPORT_UNMERGED_JOB,
  RULE_RUN_PART_JOB,
  TRANSACTION_CREATED_JOB,
};

export type { HistoryRowsSource, HistorySourceRow } from "./application/index.ts";

/**
 * BUD-21@main-flows FR 4, FR 5: the derivation of rules learns from the whole space's history — the transactions with a
 * category «з файлу» over the whole period — instead of one file. `source` still names the file the run belongs to;
 * `db` is the categorization database, `inputs` module transactions' rule inputs (read only).
 */
export function createSpaceLearningSource(
  source: HistoryRowsSource,
  deps: {
    readonly db: ModuleDatabase;
    readonly inputs: Pick<TransactionRuleInputs, "inputs" | "tableTransfers">;
  },
): HistoryRowsSource {
  return withSpaceLearningSet(source, spaceHistoryPorts(deps));
}

function spaceHistoryPorts(deps: {
  readonly db: ModuleDatabase;
  readonly inputs: Pick<TransactionRuleInputs, "inputs" | "tableTransfers">;
}): SpaceHistoryPorts {
  return {
    fileCategorised: spaceHistoryIds(deps.db),
    tableTransfers: (householdId, after, limit) => deps.inputs.tableTransfers(householdId, after, limit),
    inputs: (householdId, ids) => deps.inputs.inputs(householdId, ids),
  };
}

/**
 * BUD-21@main-flows FR 5, FR 13: the space's learning set as rows (date order), for the question of an unsure rule —
 * the rows themselves, with no history file to name.
 */
export function createSpaceLearningRows(deps: {
  readonly db: ModuleDatabase;
  readonly inputs: Pick<TransactionRuleInputs, "inputs" | "tableTransfers">;
}): (householdId: string) => Promise<readonly HistorySourceRow[]> {
  const ports = spaceHistoryPorts(deps);
  return (householdId) => spaceLearningRows(ports, householdId);
}

/** The derivation as module import-sessions' confirmation shows it (`GET /v1/category-rule-derivations/{id}`). */
export interface HistoryDerivationStarted {
  readonly id: string;
  readonly status: "running" | "completed" | "failed";
  readonly background: boolean;
  readonly count: number;
  readonly processed: number;
}

/**
 * BUD-14@PoC FR 19: the merchant of an imported row from its description when the file has no counterparty column, by
 * the rule of the history derivation (`ImportMerchants`); `merchants` — module merchants' directory, read only.
 */
export function createImportMerchants(merchants: Pick<MerchantDirectory, "knownMerchants">): ImportMerchants {
  return createImportMerchantsFor({
    async knownNames(householdId, texts) {
      const known = await merchants.knownMerchants(householdId, texts);
      return new Map([...known].map(([text, m]) => [text, m.name]));
    },
  });
}
export type { ImportMerchants } from "./application/import-merchants.ts";

/**
 * BUD-21@PoC FR 10, AC7 (wave 2 row 235): the derivation of rules started by the confirmation of a history file —
 * module import-sessions' port `HistoryServices.derivation` (src/main.ts): up to 2 000 rows derived before the answer,
 * more in the background; while one runs for the file, that one. `db` is the categorization database; `source` —
 * module import-sessions' history rows (`createHistoryDerivationRows`), `merchants` — the rules' merchant names
 * (`categorizationRulePorts(…).merchants`, read only: no merchant is born, FR 9).
 */
export function createHistoryDerivations(deps: {
  readonly db: ModuleDatabase;
  readonly source: HistoryRowsSource;
  readonly merchants: RuleDeps["merchants"];
  /** BUD-21 FR 16 (row 236): module categories' «Переказ», the category of the file's transfer rows. */
  readonly transfers: Pick<CategoryDirectory, "serviceCategory">;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly clock?: { now(): number };
}): {
  start(householdId: string, actorAccountId: string, batchId: string): Promise<HistoryDerivationStarted>;
} {
  const clock = deps.clock ?? { now: () => Date.now() };
  const derivation = {
    source: deps.source,
    merchants: deps.merchants,
    transferCategory: transferCategoryOf(deps.transfers),
    now: () => clock.now(),
    newId: deps.newId,
    failed: derivationFailed,
  };
  return {
    async start(householdId, actorAccountId, batchId) {
      const { run } = await startAndDerive(derivation, derivationsRun(deps.db), deps.audit, {
        householdId,
        actorAccountId,
        batchId,
      });
      const shown = presentRun(run);
      return {
        id: shown.id,
        status: shown.status,
        background: shown.background,
        count: shown.count,
        processed: shown.processed,
      };
    },
  };
}

/**
 * BUD-21@PoC FR 24 (wave 2 row 235): the scheduler's daily sweep (src/wiring.ts, `categorization.history-cleanup`) —
 * the derivations of history batches module import-sessions no longer stores go with their suggestions. Returns how
 * many went.
 */
export function createHistoryDerivationCleanup(deps: {
  readonly db: ModuleDatabase;
  readonly source: Pick<HistoryRowsSource, "existing">;
  readonly households: () => Promise<readonly string[]>;
}): { run(): Promise<number> } {
  return {
    async run() {
      let forgotten = 0;
      for (const householdId of await deps.households())
        forgotten += await forgetGoneBatches(
          { source: { ...deps.source, rows: async () => null } },
          derivationsRun(deps.db),
          householdId,
        );
      return forgotten;
    },
  };
}

/**
 * IMP-04@PoC FR 5 (#658): the bank's row takes the category of the manual transaction merged into it on apply — the
 * port `merged` of module transactions' `createImportedTransactions` (src/main.ts, src/wiring.ts), run right after the
 * apply commits; the job of `transactions.import-merged` runs it again if this failed. `db` is the categorization
 * database.
 */
export function createImportCategoryCarry(
  db: ModuleDatabase,
  /** #674: module transactions' lookup — a carry after the bank's row was rolled back writes nothing (src/wiring.ts). */
  transactions?: Pick<TransactionLookup, "holding">,
): (householdId: string, merge: TransactionImportMerged) => Promise<void> {
  return async (householdId, merge) => {
    if (transactions) await carryUnlessRolledBack(db, transactions, householdId, merge);
    else await db.inHousehold(householdId, (q) => carryImportMerged(categorizationTx(q), householdId, merge));
  };
}

/** At most this many transactions per read of `createTransactionCategoryRead` (the rest in the next one). */
const CATEGORY_READ_CHUNK = 1000;

/**
 * IMP-16@PoC FR 4 (wave 2 row 44): the categories of the transactions `ids` (their category and source; absent — «Без
 * категорії» never set) — the port `categories` of module transactions' `createImportedTransactions`: a category set
 * «вручну» keeps a transaction of a rolled-back batch. Read only, in chunks of 1 000 on the primary key.
 */
export function createTransactionCategoryRead(
  db: ModuleDatabase,
): (
  householdId: string,
  ids: readonly string[],
) => Promise<ReadonlyMap<string, { readonly categoryId: string | null; readonly source: string }>> {
  return async (householdId, ids) => {
    const out = new Map<string, { categoryId: string | null; source: string }>();
    for (let i = 0; i < ids.length; i += CATEGORY_READ_CHUNK) {
      const chunk = ids.slice(i, i + CATEGORY_READ_CHUNK);
      const read = await db.inHousehold(householdId, (q) => categorizationTx(q).read(householdId, chunk));
      for (const [id, c] of read) out.set(id, { categoryId: c.categoryId, source: c.source });
    }
    return out;
  };
}

/** BUD-21 FR 16: the evidence of a one-sided transfer flagged by a rule «категорія „Переказ“» (IMP-03 FR 18 list). */
export const CATEGORY_RULE_EVIDENCE = "category-rule";

/** The ports of the category rules (BUD-14 b) — other modules' public interfaces, as the rules read them. */
export type CategorizationRulePorts = Omit<RuleDeps, "categories">;

/**
 * BUD-14 b: the rules' ports from module accounts' directory (an account exists in the space), module merchants'
 * directory (the shown merchant name of a counterparty), module transactions' rule inputs and, for the tags action
 * (BUD-14 b2), module transactions' rule tags — without them the rules add no tags (src/main.ts, src/wiring.ts).
 * `transfers` (BUD-21@PoC FR 16, row 236): module transactions' one-sided flag for a rule «категорія „Переказ“» on a
 * new transaction (evidence `category-rule`, the system's entry), while `enabled` (the release flags) — without it, or
 * with the flags off, such a rule does nothing.
 */
export function categorizationRulePorts(deps: {
  readonly accounts: AccountDirectory;
  readonly merchants: MerchantDirectory;
  readonly inputs: TransactionRuleInputs;
  readonly tags?: TransactionRuleTags;
  readonly transfers?: {
    readonly flagging: OneSidedFlagging;
    readonly enabled: (householdId: string) => Promise<boolean>;
  };
  /** BUD-14@main-flows FR 11: the directory of the base of places (`WS_PLACES_DIR`); absent — nothing is looked up. */
  readonly placesDir?: string;
}): CategorizationRulePorts {
  const transfers = deps.transfers;
  return {
    ...(deps.tags ? { tags: deps.tags } : {}),
    ...(deps.placesDir !== undefined ? { places: placesReader(deps.placesDir) } : {}),
    ...(transfers
      ? {
          transfers: {
            flag: async (householdId: string, transactionId: string) =>
              (await transfers.enabled(householdId)) &&
              (await transfers.flagging.flag(householdId, null, [
                { transactionId, evidence: [CATEGORY_RULE_EVIDENCE] },
              ])) > 0,
          },
        }
      : {}),
    accounts: {
      exists: async (householdId, accountId) =>
        (await deps.accounts.postingAccount(householdId, accountId)) !== null,
      kindOf: async (householdId, accountId) =>
        (await deps.accounts.postingAccount(householdId, accountId))?.kind ?? null,
    },
    merchants: {
      async names(householdId, counterparties) {
        const shown = await deps.merchants.shownMerchants(householdId, counterparties);
        return new Map([...shown].map(([counterparty, m]) => [counterparty, m.name]));
      },
      async knownNames(householdId, counterparties) {
        const known = await deps.merchants.knownMerchants(householdId, counterparties);
        return new Map([...known].map(([counterparty, m]) => [counterparty, m.name]));
      },
    },
    inputs: deps.inputs,
  };
}

/**
 * BUD-01@PoC FR 12: the categories that existing transactions of the space have as their own category, for module
 * categories (what holds a category); BUD-02@PoC FR 23: how many transactions they are, for the dialog «Видалити
 * категорію…»; BUD-01@PoC AC 23: how many category rules set it (information: they do not hold it). Read only; `db` is the categorization database,
 * `transactions` module transactions' lookup (a row of a deleted transaction is no use).
 */
export function createCategorizationCategoryUsage(
  db: ModuleDatabase,
  transactions: Pick<TransactionLookup, "facts">,
): CategoryUsage {
  return {
    module: "categorization",
    // A category rule does not hold its category (lead decision 2026-11-26, row 221): deleting the category sends the
    // rule to «Потребує уваги» (BUD-14 FR 10); the count is in `holds` for the dialog's text only.
    used: (householdId, ids, ignoring) =>
      db.inHousehold(householdId, (q) =>
        categoriesInUse(categorizationTx(q), transactions, householdId, ids, ignoring),
      ),
    // BUD-02@PoC FR 23: the transactions with the category as their own (a split one counts by its parts).
    transactions: (householdId, categoryId) =>
      db.inHousehold(householdId, (q) =>
        countWithCategory(categorizationTx(q), transactions, householdId, categoryId),
      ),
    holds: (householdId, categoryId) =>
      db.inHousehold(householdId, async (q) => ({ rules: await ruleCount(q, householdId, categoryId) })),
  };
}

/**
 * DAT-03@PoC FR 2, AC1 (#272 item 1): the bulk target «transactions» and the action «Змінити категорію»
 * (`transactions.set-category`), for `createBulkActionsServices` (src/wiring.ts). `db` is the categorization database.
 */
export function createCategoryBulkActions(deps: {
  readonly db: ModuleDatabase;
  readonly transactions: TransactionLookup;
  readonly categories: Pick<CategoryDirectory, "category">;
}): { readonly targets: readonly BulkTarget[]; readonly actions: readonly BulkActionHandler[] } {
  return {
    targets: [transactionsCategoryTarget(deps)],
    actions: [setCategoryAction(deps)],
  };
}

/**
 * The worker's categorization queue (ARC-04; src/wiring.ts): the hand-off jobs (audit entries of changes, with the same
 * audit log as the routes'), the jobs of «Категорію об'єднано», the rules of a new transaction and the rules' audit
 * entries. `db` is the categorization database.
 */
export function createCategorizationWorkerQueue(
  db: ModuleDatabase,
  audit: Pick<AuditLog, "record">,
  categories: Pick<CategoryDirectory, "category"> & Partial<Pick<CategoryDirectory, "categories">>,
  rules: CategorizationRulePorts,
  /** The flag runtime (CICD-06): without it the rules apply to no new transaction (fails closed). */
  flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> },
  /** BUD-14 FR 7: when a background run ends (default: the system clock). */
  clock: { now(): number } = { now: () => Date.now() },
  /** BUD-21 FR 10: module import-sessions' history rows for the background derivations. */
  history?: HistoryPorts,
  /** #674: module transactions' lookup — the job of `transactions.import-merged` carries nothing onto a rolled-back row. */
  transactions?: Pick<TransactionLookup, "holding">,
  /** BUD-12: module transactions' release of a row with a reliable category from «До розбору». */
  review?: ReviewReleasePort,
): WorkerQueue {
  return categorizationWorkerQueue(
    db,
    categorizationAudit(audit),
    categories,
    {
      deps: {
        ...rules,
        categories,
        // BUD-01 FR 4: key → id of the space's system categories; a merged one gives the category it went to.
        ...(categories.categories ? { systemCategories: systemCategoriesOf(categories.categories) } : {}),
      },
      audit,
      enabled: async (householdId) => (flags ? flags.isEnabled(householdId, "categorization.rules") : false),
      importEnabled: async (householdId) =>
        flags ? flags.isEnabled(householdId, "categorization.import-categories") : false,
      clock,
    },
    history
      ? {
          source: history.source,
          merchants: rules.merchants,
          transferCategory: transferCategoryOf(history.transfers),
          now: () => clock.now(),
          newId: history.newId,
          // CICD-06: a job queued before the flag went off derives nothing; without a flag runtime — closed.
          enabled: async (householdId) =>
            flags ? flags.isEnabled(householdId, "categorization.history-rules") : false,
          failed: derivationFailed,
          // BUD-21@main-flows FR 4 (owner, 2026-12-13): «невпевнене» from 40 %.
          mixedFromPercent: MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
        }
      : undefined,
    transactions,
    review,
  );
}

/**
 * BUD-01 FR 8: module categories' «Категорію об'єднано», BUD-14 FR 8: module transactions' «Нова транзакція» and
 * IMP-04 FR 5: its «Злито з імпортом» and FIN-03 FR 11: its «Роз'єднати» become categorization jobs (src/wiring.ts).
 */
export const categorizationSubscriptions: readonly EventSubscription[] = [
  { event: categoryMerged, consumer: "categorization", job: CATEGORY_MERGED_JOB },
  { event: transactionCreated, consumer: "categorization", job: TRANSACTION_CREATED_JOB },
  { event: transactionImportMerged, consumer: "categorization", job: IMPORT_MERGED_JOB },
  { event: transactionImportUnmerged, consumer: "categorization", job: IMPORT_UNMERGED_JOB },
];

/**
 * The scheduler's daily recovery (ARC-04 FR 2–4, #249; src/wiring.ts): puts the categorization jobs the worker gave up
 * on (`dead`) back in the queue. Returns how many went back. Idempotent.
 */
export function createCategorizationRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households()) requeued += await requeueDeadJobsOf(db, householdId);
      return requeued;
    },
  };
}

/**
 * The categories of transactions as module budget counts them (BUD-02@PoC FR 9, FR 12): the category of each of `ids`
 * that has one; an absent id is «Без категорії». Read only; every call is bound to one space.
 */
export interface TransactionCategories {
  categoriesOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** IMP-08@main-flows FR 14: which new transactions the automatic categorisation has not looked at yet. */
export interface TransactionCategorizing {
  /** Which of `ids` have their job of «Нова транзакція» still to run. Read only; bound to one space. */
  queued(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
}

/**
 * BUD-12@PoC FR 17 (#3025): the transactions whose category a person set, for module transactions: such a row does not
 * go back into «До розбору» by itself.
 */
export interface TransactionsCategorizedByHand {
  /** Which of `ids` have a category set by hand. Read only; bound to one space. */
  categorizedByHand(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
}

/** `db` is the categorization module's own database (`ModuleDatabases.for("categorization")`). */
export function createTransactionCategories(
  db: ModuleDatabase,
): TransactionCategories & TransactionCategorizing & TransactionsCategorizedByHand {
  return {
    categorizedByHand: (householdId, ids) =>
      db.inHousehold(householdId, async (q) => {
        const rows = await categorizationTx(q).read(householdId, ids);
        return new Set([...rows].filter(([, row]) => row.source === "manual").map(([id]) => id));
      }),
    queued: (householdId, ids) =>
      db.inHousehold(householdId, (q) => newTransactionsQueued(q, householdId, ids)),
    categoriesOf: (householdId, ids) =>
      db.inHousehold(householdId, async (q) => {
        const rows = await categorizationTx(q).read(householdId, ids);
        const out = new Map<string, string>();
        for (const [id, row] of rows) if (row.categoryId !== null) out.set(id, row.categoryId);
        return out;
      }),
  };
}

/**
 * FIN-03@PoC FR 22 «Категорії» (BUD-01@PoC AC 20, BUD-02@PoC AC 19 «Показати транзакції»): the transactions of a
 * category by their own category, for module transactions' list (`createTransactionsServices({ categoryTransactions })`,
 * src/main.ts). Read only; `db` is the categorization module's own database.
 */
export function createCategoryTransactions(db: ModuleDatabase): CategoryTransactions {
  return {
    withCategories: (householdId, categoryIds, limit) =>
      db.inHousehold(householdId, (q) => transactionsWithCategories(q, householdId, categoryIds, limit)),
    withAnyCategory: (householdId, limit) =>
      db.inHousehold(householdId, (q) => transactionsWithAnyCategory(q, householdId, limit)),
  };
}

/** Erasure of a space's categorization (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface CategorizationErasure {
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly transactionCategories: number; readonly jobs: number }>;
}

export function createCategorizationErasure(db: ModuleDatabase): CategorizationErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdCategorization(db, householdId) };
}

/**
 * IMP-03@PoC FR 10, AC8 (refund part): the category side of a confirmed «повернення» pair, for module transfer-matching —
 * the refund takes the purchase's category when it had an income category or none (`carry`; null — nothing changed), and
 * «Роз'єднати» restores what it had (`restore`, unless the user changed it since). Each runs in its own categorization
 * transaction with its audit hand-off (the worker delivers it). `db` is the categorization database; `categories` the
 * categories directory.
 */
export interface RefundCategories {
  carry(
    householdId: string,
    /** Null — the system joins the pair (IMP-03 FR 28): `"manual"` when either category was set by hand (FR 27). */
    actorAccountId: string | null,
    pair: { readonly purchaseId: string; readonly refundId: string },
  ): Promise<RefundCategoryCarry | "manual" | null>;
  /** Which of the transactions have a category set by hand or by the user's file. */
  manualAmong(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  restore(
    householdId: string,
    actorAccountId: string,
    refundId: string,
    carry: RefundCategoryCarry,
  ): Promise<boolean>;
}

export function createRefundCategories(db: ModuleDatabase, categories: CategoryDirectory): RefundCategories {
  return {
    carry: (householdId, actorAccountId, pair) =>
      db.inHousehold(householdId, (q) =>
        carryRefundCategory(categorizationTx(q), categories, { householdId, actorAccountId, ...pair }),
      ),
    manualAmong: (householdId, ids) =>
      db.inHousehold(householdId, async (q) => {
        const found = await categorizationTx(q).manualAmong(householdId, ids);
        return new Set(found.map((c) => c.transactionId));
      }),
    restore: (householdId, actorAccountId, refundId, carry) =>
      db.inHousehold(householdId, (q) =>
        restoreRefundCategory(categorizationTx(q), { householdId, actorAccountId, refundId, carry }),
      ),
  };
}
export type { RefundCategoryCarry };
