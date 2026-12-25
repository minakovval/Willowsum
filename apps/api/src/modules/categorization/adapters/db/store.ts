import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type {
  CategorizationTx,
  CategoryHandOff,
  StoredTransactionCategory,
} from "../../application/index.ts";
import type { CategorySource } from "../../domain/index.ts";
import { publishCategoriesChanged } from "./publish.ts";
import { enqueueHandOff } from "../queue/job.ts";

/**
 * The categorization schema through the module's own role (migrations/0001_transaction_categories.sql). The row policy
 * binds the space; SQL filters it too.
 */
interface Row {
  transaction_id: string;
  category_id: string | null;
  source: CategorySource;
  version: number;
  rule_id: string | null;
  tag_rule_id: string | null;
}

const COLUMNS = `transaction_id, category_id, source, version, rule_id, tag_rule_id`;

const stored = (r: Row): StoredTransactionCategory => ({
  transactionId: r.transaction_id,
  categoryId: r.category_id,
  source: r.source,
  version: r.version,
  ruleId: r.source === "rule" ? r.rule_id : null,
  tagRuleId: r.tag_rule_id,
});

export function categorizationTx(q: HouseholdQueryRunner): CategorizationTx {
  return {
    async lock(householdId, transactionId) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM transaction_categories
          WHERE household_id = $1 AND transaction_id = $2 FOR UPDATE`,
        [householdId, transactionId],
      );
      return rows[0] ? stored(rows[0]) : null;
    },
    async read(householdId, ids) {
      if (ids.length === 0) return new Map();
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM transaction_categories
          WHERE household_id = $1 AND transaction_id = ANY($2::uuid[])`,
        [householdId, ids],
      );
      return new Map(rows.map((r) => [r.transaction_id, stored(r)]));
    },
    async insert(householdId, transactionId, next) {
      const { rowCount } = await q.query(
        `INSERT INTO transaction_categories (household_id, transaction_id, category_id, source, rule_id)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (household_id, transaction_id) DO NOTHING`,
        [householdId, transactionId, next.categoryId, next.source, next.ruleId ?? null],
      );
      if (rowCount !== 1) return false;
      await publishCategoriesChanged(q);
      return true;
    },
    async update(householdId, transactionId, next, version) {
      await q.query(
        `UPDATE transaction_categories SET category_id = $3, source = $4, version = $5, rule_id = $6, updated_at = now()
          WHERE household_id = $1 AND transaction_id = $2`,
        [householdId, transactionId, next.categoryId, next.source, version, next.ruleId ?? null],
      );
      await publishCategoriesChanged(q);
    },
    async manualAmong(householdId, ids) {
      if (ids.length === 0) return [];
      const { rows } = await q.query<{ transaction_id: string; category_id: string; updated_at: Date }>(
        `SELECT transaction_id, category_id, updated_at FROM transaction_categories
          WHERE household_id = $1 AND transaction_id = ANY($2::uuid[]) AND source IN ('manual', 'file') AND category_id IS NOT NULL
          ORDER BY updated_at DESC, transaction_id`,
        [householdId, ids],
      );
      return rows.map((r) => ({
        transactionId: r.transaction_id,
        categoryId: r.category_id,
        setAt: r.updated_at.getTime(),
      }));
    },
    async withCategories(householdId, categoryIds) {
      if (categoryIds.length === 0) return new Map();
      const { rows } = await q.query<{ transaction_id: string; category_id: string }>(
        `SELECT transaction_id, category_id FROM transaction_categories
          WHERE household_id = $1 AND category_id = ANY($2::uuid[])`,
        [householdId, categoryIds],
      );
      return new Map(rows.map((r) => [r.transaction_id, r.category_id]));
    },
    async transactionsOf(householdId, categoryId, after, limit) {
      const { rows } = await q.query<{ transaction_id: string }>(
        `SELECT transaction_id FROM transaction_categories
          WHERE household_id = $1 AND category_id = $2 AND ($3::uuid IS NULL OR transaction_id > $3::uuid)
          ORDER BY transaction_id LIMIT $4`,
        [householdId, categoryId, after, limit],
      );
      return rows.map((r) => r.transaction_id);
    },
    async move(householdId, sourceId, targetId) {
      const { rowCount } = await q.query(
        `UPDATE transaction_categories SET category_id = $3, version = version + 1, updated_at = now()
          WHERE household_id = $1 AND category_id = $2`,
        [householdId, sourceId, targetId],
      );
      if (rowCount) await publishCategoriesChanged(q);
      return rowCount ?? 0;
    },
    async setTagRule(householdId, transactionId, ruleId) {
      // No new version: the reference of «Застосовано правила», not the category a bulk action or a run restores.
      await q.query(
        `INSERT INTO transaction_categories (household_id, transaction_id, category_id, source, tag_rule_id)
         VALUES ($1, $2, NULL, 'none', $3)
         ON CONFLICT (household_id, transaction_id) DO UPDATE SET tag_rule_id = EXCLUDED.tag_rule_id`,
        [householdId, transactionId, ruleId],
      );
    },
    async lockCarry(householdId, transactionId, duplicateId) {
      // A pair seen for the first time has no row to lock (nor may the bank's category row exist yet): an empty one
      // (version 0) is made first, so a merge's and an unmerge's job of the same pair never pass each other.
      await q.query(
        `INSERT INTO carried_categories (household_id, transaction_id, duplicate_id, merged, merge_version)
         VALUES ($1, $2, $3, false, 0) ON CONFLICT (household_id, transaction_id, duplicate_id) DO NOTHING`,
        [householdId, transactionId, duplicateId],
      );
      const { rows } = await q.query<CarryRow>(
        `SELECT merged, merge_version, carried_version, before_category_id, before_source, before_rule_id,
                reverted_version
           FROM carried_categories
          WHERE household_id = $1 AND transaction_id = $2 AND duplicate_id = $3 FOR UPDATE`,
        [householdId, transactionId, duplicateId],
      );
      const r = rows[0];
      // The empty row: nothing of the pair was applied yet.
      if (
        !r ||
        (r.merge_version === 0 && !r.merged && r.carried_version === null && r.reverted_version === null)
      )
        return null;
      return {
        merged: r.merged,
        mergeVersion: r.merge_version,
        carriedVersion: r.carried_version,
        before:
          r.before_source === null
            ? null
            : {
                categoryId: r.before_category_id,
                source: r.before_source,
                ruleId: r.before_source === "rule" ? r.before_rule_id : null,
              },
        revertedVersion: r.reverted_version,
      };
    },
    async saveCarry(householdId, transactionId, duplicateId, record) {
      await q.query(
        `INSERT INTO carried_categories (household_id, transaction_id, duplicate_id, merged, merge_version,
                                         carried_version, before_category_id, before_source, before_rule_id,
                                         reverted_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (household_id, transaction_id, duplicate_id) DO UPDATE SET
           merged = EXCLUDED.merged, merge_version = EXCLUDED.merge_version,
           carried_version = EXCLUDED.carried_version, before_category_id = EXCLUDED.before_category_id,
           before_source = EXCLUDED.before_source, before_rule_id = EXCLUDED.before_rule_id,
           reverted_version = EXCLUDED.reverted_version, updated_at = now()`,
        [
          householdId,
          transactionId,
          duplicateId,
          record.merged,
          record.mergeVersion,
          record.carriedVersion,
          record.before?.categoryId ?? null,
          record.before?.source ?? null,
          record.before?.ruleId ?? null,
          record.revertedVersion,
        ],
      );
    },
    enqueueHandOff: (_householdId, handOff: CategoryHandOff) => enqueueHandOff(q, handOff),
  };
}

/** A row of `carried_categories` (migrations/0007_carried_categories.sql). */
interface CarryRow {
  merged: boolean;
  merge_version: number;
  carried_version: number | null;
  before_category_id: string | null;
  before_source: CategorySource | null;
  before_rule_id: string | null;
  reverted_version: number | null;
}

/**
 * FIN-03@PoC FR 22 «Категорії» of the list «Транзакції» (module transactions' port `CategoryTransactions`): the
 * transactions of the space whose own category is one of `categoryIds`, at most `limit` (index
 * `transaction_categories_category`; no order: a caller that reaches the bound refuses the request). Read only.
 */
export async function transactionsWithCategories(
  q: HouseholdQueryRunner,
  householdId: string,
  categoryIds: readonly string[],
  limit: number,
): Promise<string[]> {
  if (categoryIds.length === 0) return [];
  const { rows } = await q.query<{ transaction_id: string }>(
    `SELECT transaction_id FROM transaction_categories
      WHERE household_id = $1 AND category_id IS NOT NULL AND category_id = ANY($2::uuid[])
      LIMIT $3::int`,
    [householdId, categoryIds, limit],
  );
  return rows.map((r) => r.transaction_id);
}

/**
 * BUD-12@main-flows AC 1: the transactions of the space that have an own category (any), at most `limit`; the rest —
 * «Без категорії», the same definition as `categoriesOf` (a row with `category_id` null is none). Read only.
 */
export async function transactionsWithAnyCategory(
  q: HouseholdQueryRunner,
  householdId: string,
  limit: number,
): Promise<string[]> {
  const { rows } = await q.query<{ transaction_id: string }>(
    `SELECT transaction_id FROM transaction_categories
      WHERE household_id = $1 AND category_id IS NOT NULL
      LIMIT $2::int`,
    [householdId, limit],
  );
  return rows.map((r) => r.transaction_id);
}

/**
 * BUD-14@main-flows AC 12: one page of the space's transactions whose category is «з файлу» (the table import's own
 * category), in id order after `after` — on the primary key. A row stays when its transaction is rolled back with its
 * batch, so the caller checks the transactions exist (application `hasFileCategories`).
 */
export async function fileCategoryPage(
  q: HouseholdQueryRunner,
  householdId: string,
  after: string | null,
  limit: number,
): Promise<string[]> {
  const { rows } = await q.query<{ transaction_id: string }>(
    `SELECT transaction_id FROM transaction_categories
      WHERE household_id = $1 AND source = 'file' AND ($2::uuid IS NULL OR transaction_id > $2::uuid)
      ORDER BY transaction_id LIMIT $3`,
    [householdId, after, limit],
  );
  return rows.map((r) => r.transaction_id);
}
