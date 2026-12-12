import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { CreatedAccountsTx } from "../../application/created-accounts.ts";

/** The accounts a batch made from its files' data (IMP-08@main-flows FR 8; table `batch_created_accounts`). */
export function createdAccountsTx(q: HouseholdQueryRunner): CreatedAccountsTx {
  const h = q.householdId;
  return {
    async recordCreatedAccounts(batchId, rows, at) {
      for (const r of rows)
        await q.query(
          `INSERT INTO batch_created_accounts (household_id, batch_id, file_id, account_key, account_id, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (household_id, batch_id, file_id, account_key) DO NOTHING`,
          [h, batchId, r.fileId, r.key, r.accountId, at],
        );
    },
    async createdAccounts(batchId, limit) {
      const { rows } = await q.query<{
        file_id: string;
        account_key: string;
        account_id: string;
        created_at: Date;
      }>(
        `SELECT file_id, account_key, account_id, created_at FROM batch_created_accounts
          WHERE household_id = $1 AND batch_id = $2 ORDER BY file_id, account_key LIMIT $3`,
        [h, batchId, limit],
      );
      return rows.map((r) => ({
        fileId: r.file_id,
        key: r.account_key,
        accountId: r.account_id,
        createdAt: r.created_at,
      }));
    },
  };
}
