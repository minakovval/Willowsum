import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { OpeningBalancesTx } from "../../application/rollback-cleanup.ts";

/** The balances a batch gave its accounts, as they were before (IMP-16@main-flows FR 3; table `batch_opening_balances`). */
export function openingBalancesTx(q: HouseholdQueryRunner): OpeningBalancesTx {
  const h = q.householdId;
  return {
    async recordOpeningsBefore(batchId, rows, at) {
      for (const r of rows)
        await q.query(
          `INSERT INTO batch_opening_balances (household_id, batch_id, account_id, currency, before_figure, recorded_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (household_id, batch_id, account_id, currency) DO NOTHING`,
          [h, batchId, r.accountId, r.currency, r.before, at],
        );
    },
    async openingsBefore(batchId) {
      const { rows } = await q.query<{ account_id: string; currency: string; before_figure: string | null }>(
        `SELECT account_id, currency, before_figure FROM batch_opening_balances
          WHERE household_id = $1 AND batch_id = $2 ORDER BY account_id, currency`,
        [h, batchId],
      );
      return rows.map((r) => ({ accountId: r.account_id, currency: r.currency, before: r.before_figure }));
    },
  };
}
