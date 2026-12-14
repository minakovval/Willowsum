import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { AddedWalletsTx } from "../../application/added-wallets.ts";

/** The wallets a batch added to existing accounts (IMP-16@main-flows FR 3; table `batch_added_wallets`). */
export function addedWalletsTx(q: HouseholdQueryRunner): AddedWalletsTx {
  const h = q.householdId;
  return {
    async recordAddedWallets(batchId, rows, at) {
      for (const r of rows)
        await q.query(
          `INSERT INTO batch_added_wallets (household_id, batch_id, account_id, currency, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (household_id, batch_id, account_id, currency) DO NOTHING`,
          [h, batchId, r.accountId, r.currency, at],
        );
    },
    async addedWallets(batchId, limit) {
      const { rows } = await q.query<{ account_id: string; currency: string }>(
        `SELECT account_id, currency FROM batch_added_wallets
          WHERE household_id = $1 AND batch_id = $2 ORDER BY account_id, currency LIMIT $3`,
        [h, batchId, limit],
      );
      return rows.map((r) => ({ accountId: r.account_id, currency: r.currency }));
    },
  };
}
