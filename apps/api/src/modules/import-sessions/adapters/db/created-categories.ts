import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { CreatedCategoriesTx } from "../../application/created-categories.ts";

/** The categories a batch made from its files' category columns (IMP-08@main-flows FR 9; table `batch_created_categories`). */
export function createdCategoriesTx(q: HouseholdQueryRunner): CreatedCategoriesTx {
  const h = q.householdId;
  return {
    async recordCreatedCategories(batchId, rows, at, made = false) {
      for (const r of rows)
        await q.query(
          `INSERT INTO batch_created_categories
             (household_id, batch_id, file_id, category_key, category_id, group_id, group_made, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (household_id, batch_id, file_id, category_key) ${
             made
               ? "DO UPDATE SET group_id = EXCLUDED.group_id, group_made = EXCLUDED.group_made"
               : "DO NOTHING"
           }`,
          [h, batchId, r.fileId, r.key, r.categoryId, r.groupId, r.groupMade, at],
        );
    },
    async createdCategories(batchId, limit) {
      const { rows } = await q.query<{
        file_id: string;
        category_key: string;
        category_id: string;
        group_id: string;
        group_made: boolean;
        created_at: Date;
      }>(
        `SELECT file_id, category_key, category_id, group_id, group_made, created_at FROM batch_created_categories
          WHERE household_id = $1 AND batch_id = $2 ORDER BY file_id, category_key LIMIT $3`,
        [h, batchId, limit],
      );
      return rows.map((r) => ({
        fileId: r.file_id,
        key: r.category_key,
        categoryId: r.category_id,
        groupId: r.group_id,
        groupMade: r.group_made,
        createdAt: r.created_at,
      }));
    },
  };
}
