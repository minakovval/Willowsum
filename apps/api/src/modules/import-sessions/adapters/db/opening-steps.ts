import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { OpeningStep, OpeningStepTx } from "../../application/opening-steps.ts";
import { enqueueOpening } from "../queue/job.ts";

/** IMP-08@main-flows FR 8 (issue #2687): the balances the apply could not set (table `opening_balance_steps`). */
export function openingStepsTx(q: HouseholdQueryRunner): OpeningStepTx {
  const h = q.householdId;
  return {
    async supersedeOpeningSteps(batchId, saidAt, wallets) {
      for (const w of wallets)
        await q.query(
          `UPDATE opening_balance_steps SET state = 'superseded'
            WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND batch_id <> $4 AND state = 'pending'
              AND said_at <= $5`,
          [h, w.accountId, w.currency, batchId, saidAt],
        );
    },
    async recordOpeningSteps(steps) {
      for (const s of steps) {
        const { rows } = await q.query<{ state: string }>(
          `INSERT INTO opening_balance_steps (household_id, batch_id, account_id, currency, amount, actor_id, said_at,
                                              said_day, operations, expected_state, state, refusal)
           SELECT $1, $2::uuid, $3::uuid, $4, $5, $6::uuid, $7::timestamptz, $8::date, $9, $10,
                  CASE WHEN newer THEN 'superseded' WHEN $10::text IS NULL THEN 'refused' ELSE 'pending' END,
                  CASE WHEN NOT newer AND $10::text IS NULL THEN 'unreadable' END
             FROM (SELECT EXISTS (SELECT 1 FROM opening_balance_steps
                                   WHERE household_id = $1 AND account_id = $3::uuid AND currency = $4
                                     AND batch_id <> $2::uuid AND said_at > $7::timestamptz) AS newer) n
           ON CONFLICT (household_id, batch_id, account_id, currency) DO NOTHING
           RETURNING state`,
          [
            h,
            s.batchId,
            s.accountId,
            s.currency,
            s.amount,
            s.actorId,
            s.saidAt,
            s.snapshot?.day ?? null,
            s.snapshot?.operations ?? null,
            s.snapshot?.state ?? null,
          ],
        );
        if (rows[0]?.state === "pending")
          await enqueueOpening(q, { batchId: s.batchId, accountId: s.accountId, currency: s.currency });
      }
    },
    async openingStep(batchId, accountId, currency) {
      const { rows } = await q.query<{
        amount: string;
        actor_id: string;
        said_at: Date;
        said_day: string | null;
        operations: string | null;
        expected_state: string | null;
        state: OpeningStep["state"];
      }>(
        `SELECT amount, actor_id, said_at, said_day::text AS said_day, operations, expected_state, state
           FROM opening_balance_steps
          WHERE household_id = $1 AND batch_id = $2 AND account_id = $3 AND currency = $4 FOR UPDATE`,
        [h, batchId, accountId, currency],
      );
      const r = rows[0];
      if (!r) return null;
      return {
        batchId,
        accountId,
        currency,
        amount: r.amount,
        actorId: r.actor_id,
        saidAt: r.said_at,
        snapshot:
          r.said_day !== null && r.operations !== null && r.expected_state !== null
            ? { day: r.said_day, operations: r.operations, state: r.expected_state }
            : null,
        state: r.state,
      };
    },
    async openingStatesLeft(accountId, currency) {
      const { rows } = await q.query<{ after_state: string }>(
        `SELECT after_state FROM opening_balance_steps
          WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND after_state IS NOT NULL`,
        [h, accountId, currency],
      );
      return rows.map((r) => r.after_state);
    },
    async finishOpeningStep(step, state, left) {
      await q.query(
        `UPDATE opening_balance_steps SET state = $5, refusal = $6, after_state = $7
          WHERE household_id = $1 AND batch_id = $2 AND account_id = $3 AND currency = $4`,
        [
          h,
          step.batchId,
          step.accountId,
          step.currency,
          state,
          left?.refusal ?? null,
          left?.afterState ?? null,
        ],
      );
    },
    async cancelOpeningSteps(batchId) {
      await q.query(
        `UPDATE opening_balance_steps SET state = 'cancelled'
          WHERE household_id = $1 AND batch_id = $2 AND state = 'pending'`,
        [h, batchId],
      );
    },
  };
}
