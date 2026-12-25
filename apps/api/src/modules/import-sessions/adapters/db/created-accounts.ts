import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { ApplyAccountRefused, type CreatedAccountsTx } from "../../application/created-accounts.ts";

/** The accounts a batch made from its files' data (IMP-08@main-flows FR 8; table `batch_created_accounts`). */
export function createdAccountsTx(q: HouseholdQueryRunner): CreatedAccountsTx {
  const h = q.householdId;
  return {
    async recordCreatedAccounts(batchId, rows, at) {
      // One row for each account: after a re-reading a key may hold another account than the one recorded under it
      // (issue #2368), and «Скасувати імпорт» must find both. The new one then takes a spare key, from `a999` down.
      // The batch is locked first: of two applies at once the second sees the first one's rows.
      await q.query("SELECT 1 FROM batches WHERE household_id = $1 AND id = $2 FOR UPDATE", [h, batchId]);
      const { rows: there } = await q.query<{ file_id: string; account_key: string; account_id: string }>(
        `SELECT file_id, account_key, account_id FROM batch_created_accounts
          WHERE household_id = $1 AND batch_id = $2`,
        [h, batchId],
      );
      const taken = new Set(there.map((r) => `${r.file_id}:${r.account_key}`));
      const recorded = new Set(there.map((r) => `${r.file_id}:${r.account_id}`));
      for (const r of rows) {
        if (recorded.has(`${r.fileId}:${r.accountId}`)) continue;
        let key = r.key;
        for (let n = 999; taken.has(`${r.fileId}:${key}`); n--) {
          // Never an account without its record: the cancel would not find it.
          if (n < 0) throw new ApplyAccountRefused(r.fileId, r.key, "account-invalid");
          key = `a${n}`;
        }
        await q.query(
          `INSERT INTO batch_created_accounts (household_id, batch_id, file_id, account_key, account_id, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [h, batchId, r.fileId, key, r.accountId, at],
        );
        taken.add(`${r.fileId}:${key}`);
        recorded.add(`${r.fileId}:${r.accountId}`);
      }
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
