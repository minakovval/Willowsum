// Public interface of the categories module (ARC-01 FR 2). Other modules import only this file.
import { systemClock } from "../../platform/adapters/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { AuditLog } from "../audit/index.ts";
import {
  categoriesAudit,
  categoriesRoutes,
  categoriesTx,
  eraseHouseholdCategories,
} from "./adapters/index.ts";
import {
  confirmHistoryLabels,
  createFileCategory,
  ensureTree,
  type FileCategoryInput,
  type FileCategoryMatches,
  matchFileCategories,
  type FileCategoryResult,
  planHistoryLabels,
  removeImportedCategories,
  type ImportedCategoriesResult,
  type ImportedCategory,
  transactionCount,
  type CategoryUsage,
  type TransactionCounts,
  type LabelsResult,
  type ResolvedLabel,
  type StoredCategory,
} from "./application/index.ts";
import type { FileLabelCount, LabelChoice } from "./domain/index.ts";
export type { CategoryUsage, LabelRefusal, LabelsResult, ResolvedLabel } from "./application/index.ts";
import type { CategoryKind, CategoryState, ServiceCategoryKey } from "./domain/index.ts";
import { categoryMerged } from "./events.ts";

export const categoriesModule = defineModule({
  name: "categories",
  publishes: [categoryMerged],
  consumes: [],
  routes: categoriesRoutes,
});

export { createCategoriesServices, type CategoriesServices } from "./adapters/index.ts";
export { categoryMerged, type CategoryMerged } from "./events.ts";
export { CATEGORY_KINDS, CATEGORY_STATES, FEE_CATEGORY_KEY, SERVICE_CATEGORY_KEYS } from "./domain/index.ts";
export type { CategoryKind, CategoryState, ServiceCategoryKey } from "./domain/index.ts";
export { HISTORY_GROUP_NAMES } from "./domain/index.ts";
export type {
  FileLabelCount,
  GroupTarget,
  LabelChoice,
  LabelOutcome,
  LabelPlan,
  LabelQuestion,
  PlannedGroup,
  PlannedLabel,
} from "./domain/index.ts";

/** A category of a space as other modules check it (BUD-01@PoC FR 9). */
export interface CategoryRef {
  readonly id: string;
  readonly groupId: string;
  readonly kind: CategoryKind;
  readonly systemKey: string | null;
  /** «hidden» — out of the budget plan (its records count in «Інше»); «retired» — merged away, see `mergedInto`. */
  readonly state: CategoryState;
  /** FR 8: the category in use its records went to; null unless merged. */
  readonly mergedInto: string | null;
  /** FR 11: «обов'язкова»; null for income and service categories. */
  readonly essential: boolean | null;
}

/**
 * FR 9: categories of transactions, rules, split parts and limits belong to the space's tree — the modules that keep
 * them (categorization, budget, recurring) check each one here. Every call is bound to one space; a category of
 * another space is null, like an unknown one.
 */
export interface CategoryDirectory {
  category(householdId: string, categoryId: string): Promise<CategoryRef | null>;
  /**
   * Runs `run` with the category (null — unknown in the space) while its row is held `FOR SHARE` in a transaction of
   * this module: a delete or a merge of it waits until `run` has settled, so a record `run` commits to another module's
   * table (a pair's fee category) is seen by that delete's «used» check. `run` must not call this module.
   */
  holding<T>(
    householdId: string,
    categoryId: string,
    run: (category: CategoryRef | null) => Promise<T>,
  ): Promise<T>;
  /** «Переказ» or «Коригування» of the space (FR 1, FR 7), for transfer matching and balance adjustments. */
  serviceCategory(householdId: string, key: ServiceCategoryKey): Promise<CategoryRef | null>;
  /**
   * Every category of the space's tree — hidden ones too, and merged ones (`retired`, with `mergedInto`): a split part or
   * a transaction not yet moved may still name one (BUD-02: the budget's groups and limits; merged — counted in the target).
   */
  categories(householdId: string): Promise<readonly CategoryRef[]>;
}

const ref = (c: StoredCategory): CategoryRef => ({
  id: c.id,
  groupId: c.groupId,
  kind: c.kind,
  systemKey: c.systemKey,
  state: c.state,
  mergedInto: c.mergedInto,
  essential: c.essential,
});

/** `db` is the categories module's own database (`ModuleDatabases.for("categories")`). */
export function createCategoryDirectory(options: {
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
}): CategoryDirectory {
  const deps = { audit: categoriesAudit(options.audit), newId: options.newId, now: () => systemClock.now() };
  const read = async (
    householdId: string,
    find: (tx: ReturnType<typeof categoriesTx>) => Promise<StoredCategory | null>,
  ) => {
    await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
    const row = await options.db.inHousehold(householdId, (q) => find(categoriesTx(q)));
    return row ? ref(row) : null;
  };
  return {
    category: (householdId, categoryId) => read(householdId, (tx) => tx.category(householdId, categoryId)),
    async holding(householdId, categoryId, run) {
      await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
      return options.db.inHousehold(householdId, async (q) => {
        const row = await categoriesTx(q).category(householdId, categoryId, "share");
        return run(row ? ref(row) : null);
      });
    },
    serviceCategory: (householdId, key) => read(householdId, (tx) => tx.bySystemKey(householdId, key)),
    async categories(householdId) {
      await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
      const { groups, rows } = await options.db.inHousehold(householdId, async (q) => ({
        groups: await categoriesTx(q).groups(householdId),
        rows: await categoriesTx(q).categories(householdId, { withRetired: true }),
      }));
      // BUD-02 FR 26: the groups come in the space's order (one for everybody), the categories in each by position.
      const place = new Map(groups.map((g, i) => [g.id, i]));
      return rows
        .map((c, i) => ({ c, i }))
        .sort((a, b) => (place.get(a.c.groupId) ?? 1e9) - (place.get(b.c.groupId) ?? 1e9) || a.i - b.i)
        .map(({ c }) => ref(c));
    },
  };
}

/** Erasure of a space's categories (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface CategoriesErasure {
  eraseHousehold(householdId: string): Promise<{
    readonly categories: number;
    readonly groups: number;
    readonly idempotencyKeys: number;
    readonly events: number;
    readonly jobs: number;
    readonly labelMappings: number;
  }>;
}

export function createCategoriesErasure(db: ModuleDatabase): CategoriesErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdCategories(db, householdId) };
}

/**
 * BUD-21@PoC FR 7, FR 8, FR 25 (wave 2 row 234): the labels of a history file against the space's tree, for module
 * import-sessions (wired in src/main.ts). `plan` writes nothing (the step «Перевірка розпізнавання»); `confirm` creates
 * what the plan creates, shows the hidden categories chosen and keeps the matchings, with one audit entry.
 */
export interface HistoryLabels {
  plan(
    householdId: string,
    counts: readonly FileLabelCount[],
    choices: readonly LabelChoice[],
  ): Promise<LabelsResult<object>>;
  confirm(
    caller: { readonly householdId: string; readonly actorId: string },
    batchId: string,
    counts: readonly FileLabelCount[],
    choices: readonly LabelChoice[],
  ): Promise<LabelsResult<{ readonly resolved: readonly ResolvedLabel[] }>>;
}

/**
 * IMP-08@main-flows FR 9, FR 10 (G3 part 3): «Створити категорію» of a batch, made when the batch is applied (module
 * import-sessions; wired in src/main.ts). Idempotent by the id the batch derives. One space per call; never changes a
 * category that exists.
 */
export interface FileCategoryCreation {
  create(householdId: string, actorAccountId: string, input: FileCategoryInput): Promise<FileCategoryResult>;
  /** Whether `groupId` is a group of the space that a category can be made in (not a service group); for the decision. */
  groupUsable(householdId: string, groupId: string): Promise<boolean>;
  /**
   * IMP-08@main-flows FR 11 (G15 part 1): the categories of the space the labels of a file match (the history import's
   * rules), and the names of `ids` (those a decision maps to). Read only; one space per call.
   */
  match(householdId: string, labels: readonly string[], ids: readonly string[]): Promise<FileCategoryMatches>;
}

export type {
  FileCategoryGroup,
  FileCategoryInput,
  FileCategoryMatch,
  FileCategoryMatches,
  FileCategoryNamed,
  FileCategoryResult,
} from "./application/index.ts";

export function createFileCategoryCreation(options: {
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly clock?: { now(): number };
}): FileCategoryCreation {
  const clock = options.clock ?? systemClock;
  const deps = { audit: categoriesAudit(options.audit), newId: options.newId, now: () => clock.now() };
  return {
    async groupUsable(householdId, groupId) {
      await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
      const group = await options.db.inHousehold(householdId, (q) =>
        categoriesTx(q).group(householdId, groupId),
      );
      return group !== null && group !== undefined && group.kind !== "service";
    },
    async match(householdId, labels, ids) {
      await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
      return options.db.inHousehold(householdId, (q) =>
        matchFileCategories(categoriesTx(q), householdId, labels, ids),
      );
    },
    async create(householdId, actorAccountId, input) {
      await options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
      return options.db.inHousehold(householdId, (q) =>
        createFileCategory(deps, categoriesTx(q), { householdId, accountId: actorAccountId }, input),
      );
    },
  };
}

export type {
  CategoryKeepReason,
  ImportedCategoriesResult,
  ImportedCategory,
  ImportedCategoryOutcome,
  ImportedGroupOutcome,
} from "./application/index.ts";

/**
 * IMP-16@main-flows FR 3 (G4): the categories (and groups) an import made, removed by «Скасувати імпорт» when nothing holds
 * them. `plan` is read only (the dialog: `ignoring` — the transactions the rollback is about to take, lower-case ids);
 * `remove` removes what nothing holds and returns what stays with the reason. Idempotent; one space per call.
 */
export interface ImportedCategoryRemoval {
  plan(
    householdId: string,
    items: readonly ImportedCategory[],
    ignoring: ReadonlySet<string>,
  ): Promise<ImportedCategoriesResult>;
  remove(
    householdId: string,
    actorAccountId: string,
    items: readonly ImportedCategory[],
  ): Promise<ImportedCategoriesResult>;
}

export function createImportedCategoryRemoval(options: {
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly clock?: { now(): number };
  readonly usage: readonly CategoryUsage[];
}): ImportedCategoryRemoval {
  const clock = options.clock ?? systemClock;
  const deps = { audit: categoriesAudit(options.audit), newId: options.newId, now: () => clock.now() };
  return {
    plan: (householdId, items, ignoring) =>
      options.db.inHousehold(householdId, (q) =>
        removeImportedCategories(
          deps,
          options.usage,
          categoriesTx(q),
          { householdId, accountId: householdId },
          items,
          { dryRun: true, ignoring },
        ),
      ),
    remove: (householdId, actorAccountId, items) =>
      options.db.inHousehold(householdId, (q) =>
        removeImportedCategories(
          deps,
          options.usage,
          categoriesTx(q),
          { householdId, accountId: actorAccountId },
          items,
          { dryRun: false },
        ),
      ),
  };
}

export function createHistoryLabels(options: {
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly clock?: { now(): number };
  /** FR 7: the modules that keep transactions' categories — the choice among similar categories by their count. */
  readonly usage?: readonly CategoryUsage[];
}): HistoryLabels {
  const clock = options.clock ?? systemClock;
  const usage = options.usage ?? [];
  const counted: TransactionCounts = async (householdId, ids) =>
    new Map(
      await Promise.all(ids.map(async (id) => [id, await transactionCount(usage, householdId, id)] as const)),
    );
  const deps = { audit: categoriesAudit(options.audit), newId: options.newId, now: () => clock.now() };
  const tree = (householdId: string) =>
    options.db.inHousehold(householdId, (q) => ensureTree(deps, categoriesTx(q), householdId));
  return {
    async plan(householdId, counts, choices) {
      await tree(householdId);
      return options.db.inHousehold(householdId, (q) =>
        planHistoryLabels(categoriesTx(q), householdId, counts, choices, counted),
      );
    },
    async confirm(caller, batchId, counts, choices) {
      await tree(caller.householdId);
      return options.db.inHousehold(caller.householdId, (q) =>
        confirmHistoryLabels(
          deps,
          categoriesTx(q),
          { householdId: caller.householdId, accountId: caller.actorId },
          batchId,
          counts,
          choices,
          counted,
        ),
      );
    },
  };
}
