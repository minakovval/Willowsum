import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { SpaceHistoryPorts } from "../../application/index.ts";

/**
 * The learning set's ids (BUD-21@main-flows FR 5): the space's transactions whose category came from the file, in the
 * module's own role; the row policy binds the space and SQL filters it too. A keyset page in transaction id order.
 */
export function spaceHistoryIds(db: ModuleDatabase): SpaceHistoryPorts["fileCategorised"] {
  return (householdId, after, limit) =>
    db.inHousehold(householdId, async (q) => {
      const { rows } = await q.query<{ transaction_id: string; category_id: string }>(
        `SELECT transaction_id, category_id FROM transaction_categories
          WHERE household_id = $1 AND source = 'file' AND category_id IS NOT NULL
            AND ($2::uuid IS NULL OR transaction_id > $2::uuid)
          ORDER BY transaction_id LIMIT $3`,
        [householdId, after, limit],
      );
      return rows.map((r) => ({ transactionId: r.transaction_id, categoryId: r.category_id }));
    });
}
