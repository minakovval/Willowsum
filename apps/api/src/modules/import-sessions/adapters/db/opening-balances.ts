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
    async recordOpeningsAfter(batchId, rows, at) {
      // The first record stays: a retried apply or the recovery reads the figure again, maybe the person's by then.
      for (const r of rows)
        await q.query(
          `UPDATE batch_opening_balances SET after_figure = $5, after_at = $6
            WHERE household_id = $1 AND batch_id = $2 AND account_id = $3 AND currency = $4 AND after_at IS NULL`,
          [h, batchId, r.accountId, r.currency, r.after, at],
        );
    },
    async replaceOpeningAfter(batchId, r, at) {
      await q.query(
        `UPDATE batch_opening_balances SET after_figure = $5, after_at = $6
          WHERE household_id = $1 AND batch_id = $2 AND account_id = $3 AND currency = $4`,
        [h, batchId, r.accountId, r.currency, r.after, at],
      );
    },
    async openingsBefore(batchId) {
      const { rows } = await q.query<{
        account_id: string;
        currency: string;
        before_figure: string | null;
        after_figure: string | null;
        after_at: Date | null;
      }>(
        `SELECT account_id, currency, before_figure, after_figure, after_at FROM batch_opening_balances
          WHERE household_id = $1 AND batch_id = $2 ORDER BY account_id, currency`,
        [h, batchId],
      );
      return rows.map((r) => ({
        accountId: r.account_id,
        currency: r.currency,
        before: r.before_figure,
        ...(r.after_at !== null ? { after: r.after_figure } : {}),
      }));
    },
  };
}
