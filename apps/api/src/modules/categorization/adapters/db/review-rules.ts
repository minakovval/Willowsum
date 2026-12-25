import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type {
  CategoryApplied,
  ReviewRuleItem,
  ReviewRuleRun,
  ReviewRulesTx,
} from "../../application/index.ts";
import type { CategorySource } from "../../domain/index.ts";
import { publishCategoriesChanged } from "./publish.ts";

/**
 * The runs of «Запам'ятати: <мерчант> → <категорія>» of «До розбору» (BUD-12@PoC FR 14, row D4 part 2;
 * migrations/0013_review_rule_runs.sql) through the module's own role. The row policy binds the space; SQL filters it
 * too. All writes are set-based (a queue may hold thousands of transactions), under the rows' locks in id order.
 */
interface RunRow {
  id: string;
  actor_account_id: string;
  merchant_id: string;
  rule_id: string;
  rule_created: boolean;
  category_id: string;
  status: "completed" | "undone";
  confirmed_count: number;
  categorized_count: number;
  restored_count: number | null;
  not_restored_count: number | null;
  rule_removed: boolean | null;
  created_ms: string;
}

const RUN_COLUMNS = `id, actor_account_id, merchant_id, rule_id, rule_created, category_id, status, confirmed_count,
  categorized_count, restored_count, not_restored_count, rule_removed,
  (extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms`;

const runOf = (r: RunRow): ReviewRuleRun => ({
  id: r.id,
  actorAccountId: r.actor_account_id,
  merchantId: r.merchant_id,
  ruleId: r.rule_id,
  ruleCreated: r.rule_created,
  categoryId: r.category_id,
  status: r.status,
  confirmed: r.confirmed_count,
  categorized: r.categorized_count,
  restored: r.restored_count,
  notRestored: r.not_restored_count,
  ruleRemoved: r.rule_removed,
  createdAt: Number(r.created_ms),
});

export function reviewRulesTx(q: HouseholdQueryRunner): ReviewRulesTx {
  return {
    async insertRun(
      householdId: string,
      run: {
        id: string;
        actorAccountId: string;
        merchantId: string;
        ruleId: string;
        ruleCreated: boolean;
        categoryId: string;
        confirmed: number;
        categorized: number;
        at: number;
      },
    ): Promise<void> {
      await q.query(
        `INSERT INTO review_rule_runs (household_id, id, actor_account_id, merchant_id, rule_id, rule_created,
                                       category_id, status, confirmed_count, categorized_count, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'completed', $8, $9, to_timestamp($10::double precision / 1000))`,
        [
          householdId,
          run.id,
          run.actorAccountId,
          run.merchantId,
          run.ruleId,
          run.ruleCreated,
          run.categoryId,
          run.confirmed,
          run.categorized,
          run.at,
        ],
      );
    },
    async insertItems(
      householdId: string,
      runId: string,
      items: readonly {
        id: string;
        afterVersion: number;
        applied: CategoryApplied | null;
      }[],
    ): Promise<void> {
      if (items.length === 0) return;
      const applied = items.map((i) => i.applied);
      await q.query(
        `INSERT INTO review_rule_run_items (household_id, run_id, transaction_id, after_version, category_changed,
                                            before_category_id, before_source, before_rule_id, after_category_version)
         SELECT $1, $2, t.id, t.v, t.changed, t.bc, t.bs, t.br, t.cv
           FROM unnest($3::uuid[], $4::int[], $5::boolean[], $6::uuid[], $7::text[], $8::uuid[], $9::int[])
                AS t(id, v, changed, bc, bs, br, cv)`,
        [
          householdId,
          runId,
          items.map((i) => i.id),
          items.map((i) => i.afterVersion),
          applied.map((a) => a !== null),
          applied.map((a) => a?.beforeCategoryId ?? null),
          applied.map((a) => a?.beforeSource ?? null),
          applied.map((a) => a?.beforeRuleId ?? null),
          applied.map((a) => a?.afterCategoryVersion ?? null),
        ],
      );
    },
    async run(householdId: string, id: string, lock = false): Promise<ReviewRuleRun | null> {
      const { rows } = await q.query<RunRow>(
        `SELECT ${RUN_COLUMNS} FROM review_rule_runs WHERE household_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`,
        [householdId, id],
      );
      return rows[0] ? runOf(rows[0]) : null;
    },
    async items(householdId: string, runId: string): Promise<readonly ReviewRuleItem[]> {
      const { rows } = await q.query<{
        transaction_id: string;
        after_version: number;
        category_changed: boolean;
        before_category_id: string | null;
        before_source: CategorySource | null;
        before_rule_id: string | null;
        after_category_version: number | null;
      }>(
        `SELECT transaction_id, after_version, category_changed, before_category_id, before_source, before_rule_id,
                after_category_version
           FROM review_rule_run_items WHERE household_id = $1 AND run_id = $2 ORDER BY transaction_id`,
        [householdId, runId],
      );
      return rows.map((r) => ({
        transactionId: r.transaction_id,
        afterVersion: r.after_version,
        categoryChanged: r.category_changed,
        beforeCategoryId: r.before_category_id,
        beforeSource: r.before_source,
        beforeRuleId: r.before_rule_id,
        afterCategoryVersion: r.after_category_version,
      }));
    },
    async markUndone(
      householdId: string,
      id: string,
      undo: {
        actorAccountId: string;
        restored: number;
        notRestored: number;
        ruleRemoved: boolean;
        at: number;
      },
    ): Promise<void> {
      await q.query(
        `UPDATE review_rule_runs
            SET status = 'undone', undo_actor_account_id = $3, restored_count = $4, not_restored_count = $5,
                rule_removed = $6, undone_at = to_timestamp($7::double precision / 1000)
          WHERE household_id = $1 AND id = $2`,
        [householdId, id, undo.actorAccountId, undo.restored, undo.notRestored, undo.ruleRemoved, undo.at],
      );
    },
    /**
     * Sets `categoryId` with the source `rule` (the rule `ruleId`) on each of `ids` whose category was not set by hand and
     * is not that already; the rows locked in id order. Returns what each changed row was before and its new version.
     */
    async applyRuleCategory(
      householdId: string,
      ids: readonly string[],
      categoryId: string,
      ruleId: string,
    ): Promise<readonly CategoryApplied[]> {
      if (ids.length === 0) return [];
      const { rows: current } = await q.query<{
        transaction_id: string;
        category_id: string | null;
        source: CategorySource;
        rule_id: string | null;
        version: number;
      }>(
        `SELECT transaction_id, category_id, source, rule_id, version FROM transaction_categories
          WHERE household_id = $1 AND transaction_id = ANY($2::uuid[]) ORDER BY transaction_id FOR UPDATE`,
        [householdId, ids],
      );
      const have = new Map(current.map((r) => [r.transaction_id, r]));
      const changed: CategoryApplied[] = [];
      const updates: { id: string; version: number }[] = [];
      const inserts: string[] = [];
      for (const id of ids) {
        const row = have.get(id);
        if (!row) {
          inserts.push(id);
          continue;
        }
        if (row.source === "manual" || row.source === "file") continue;
        if (row.category_id === categoryId && row.source === "rule" && row.rule_id === ruleId) continue;
        updates.push({ id, version: row.version });
        changed.push({
          transactionId: id,
          beforeCategoryId: row.category_id,
          beforeSource: row.source,
          beforeRuleId: row.rule_id,
          afterCategoryVersion: row.version + 1,
        });
      }
      if (updates.length > 0)
        await q.query(
          `UPDATE transaction_categories SET category_id = $3, source = 'rule', rule_id = $4, version = version + 1,
                  updated_at = now()
            WHERE household_id = $1 AND transaction_id = ANY($2::uuid[])`,
          [householdId, updates.map((u) => u.id), categoryId, ruleId],
        );
      if (inserts.length > 0) {
        // A row another writer inserted since the read is left to it (the run does not overwrite it).
        const { rows } = await q.query<{ transaction_id: string }>(
          `INSERT INTO transaction_categories (household_id, transaction_id, category_id, source, rule_id)
           SELECT $1, t, $3, 'rule', $4 FROM unnest($2::uuid[]) AS t
           ON CONFLICT (household_id, transaction_id) DO NOTHING
           RETURNING transaction_id`,
          [householdId, inserts, categoryId, ruleId],
        );
        for (const r of rows)
          changed.push({
            transactionId: r.transaction_id,
            beforeCategoryId: null,
            beforeSource: "none",
            beforeRuleId: null,
            afterCategoryVersion: 1,
          });
      }
      if (changed.length > 0) await publishCategoriesChanged(q);
      return changed;
    },
    /**
     * «Скасувати»: each item whose category the run set and whose category row is still at the version the run left gets
     * its earlier category back (version + 1); the others keep what they have. Returns how many came back.
     */
    async restoreCategories(householdId: string, items: readonly ReviewRuleItem[]): Promise<number> {
      const changed = items.filter((i) => i.categoryChanged && i.afterCategoryVersion !== null);
      if (changed.length === 0) return 0;
      const { rowCount } = await q.query(
        `UPDATE transaction_categories c
            SET category_id = t.bc, source = t.bs, rule_id = t.br, version = c.version + 1, updated_at = now()
           FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::uuid[], $6::int[]) AS t(id, bc, bs, br, cv)
          WHERE c.household_id = $1 AND c.transaction_id = t.id AND c.version = t.cv`,
        [
          householdId,
          changed.map((i) => i.transactionId),
          changed.map((i) => i.beforeCategoryId),
          changed.map((i) => i.beforeSource),
          changed.map((i) => i.beforeRuleId),
          changed.map((i) => i.afterCategoryVersion),
        ],
      );
      if (rowCount) await publishCategoriesChanged(q);
      return rowCount ?? 0;
    },
  };
}
