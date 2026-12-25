import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { CreatedAccountsTx } from "../../application/created-accounts.ts";

/** The accounts a batch made from its files' data (IMP-08@main-flows FR 8; table `batch_created_accounts`). */
export function createdAccountsTx(q: HouseholdQueryRunner): CreatedAccountsTx {
  const h = q.householdId;
  return {
    async recordCreatedAccounts(batchId, rows, at) {
      // One row for each account: after a re-reading a key may hold another account than the one recorded under it
      // (issue #2368), and «Скасувати імпорт» must find both. The new one then takes a spare key, from `a999` down.
      for (const r of rows)
        await q.query(
          `INSERT INTO batch_created_accounts (household_id, batch_id, file_id, account_key, account_id, created_at)
           SELECT $1::uuid, $2::uuid, $3::uuid, k.key, $5::uuid, $6::timestamptz
             FROM (SELECT $4::text AS key, 0 AS place
                    UNION ALL SELECT 'a' || n, 1000 - n FROM generate_series(0, 999) AS n) k
            WHERE NOT EXISTS (SELECT 1 FROM batch_created_accounts
                               WHERE household_id = $1::uuid AND batch_id = $2::uuid AND file_id = $3::uuid
                                 AND (account_id = $5::uuid OR account_key = k.key))
            ORDER BY k.place LIMIT 1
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
