import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { HoldTx } from "../../application/index.ts";
import { dismissedKeys, insertDismissal } from "./dismissal-store.ts";
import { publishPairsChanged } from "./publish.ts";

/**
 * The space's pairing lock: confirming a refund pair and a hold pair take it first, so a transaction is never in both
 * (their tables have each their own unique keys). Held until the transaction ends.
 *
 * The wait is bounded, as accounts' `lockAccounts` is: a refund's action waits here with its transactions' rows locked,
 * and a hold's action waits for a transaction's row with this lock taken. PostgreSQL does not see such a circle (the two
 * waits are joined in this process), so without a bound both would wait for good. After `PAIRING_LOCK_WAIT` the waiter gives
 * up (55P03): nothing is written, the request answers 500 (try again) and the holder goes on.
 */
export async function lockPairing(q: HouseholdQueryRunner, householdId: string): Promise<void> {
  const { rows } = await q.query<{ taken: boolean }>(
    `SELECT pg_try_advisory_xact_lock(hashtextextended('transfer-matching.pairs:' || $1::text, 0)) AS taken`,
    [householdId],
  );
  if (rows[0]?.taken === true) return;
  const { rows: setting } = await q.query<{ before: string }>(
    `SELECT current_setting('lock_timeout') AS before`,
  );
  await q.query(`SELECT set_config('lock_timeout', $1, true)`, [PAIRING_LOCK_WAIT]);
  await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('transfer-matching.pairs:' || $1::text, 0))`, [
    householdId,
  ]);
  await q.query(`SELECT set_config('lock_timeout', $1, true)`, [setting[0]!.before]);
}

/** How long a pair's action waits for the space's pairing lock (see `lockPairing`). */
export const PAIRING_LOCK_WAIT = "5s";

/** `hold_pairs` through the module's own role (migrations/0002_hold_pairs.sql); the row policy binds the space. */
export function holdTx(q: HouseholdQueryRunner): HoldTx {
  return {
    async pairedIds(householdId) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT hold_id::text AS id FROM hold_pairs WHERE household_id = $1
         UNION SELECT charge_id::text FROM hold_pairs WHERE household_id = $1
         UNION SELECT refund_id::text FROM refund_pairs WHERE household_id = $1
         UNION SELECT purchase_id::text FROM refund_pairs WHERE household_id = $1`,
        [householdId],
      );
      return new Set(rows.map((r) => r.id));
    },
    async insert(householdId, holdId, chargeId) {
      await lockPairing(q, householdId);
      const { rows } = await q.query(
        `SELECT 1 FROM refund_pairs WHERE household_id = $1 AND (refund_id IN ($2, $3) OR purchase_id IN ($2, $3))`,
        [householdId, holdId, chargeId],
      );
      if (rows.length > 0) return false;
      const { rowCount } = await q.query(
        `INSERT INTO hold_pairs (household_id, hold_id, charge_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [householdId, holdId, chargeId],
      );
      if (rowCount !== 1) return false;
      await publishPairsChanged(q);
      return true;
    },
    async dismissed(householdId) {
      return dismissedKeys(q, householdId, "hold");
    },
    async dismiss(householdId, holdId, chargeId) {
      return insertDismissal(q, householdId, "hold", holdId, chargeId);
    },
    async confirmed(householdId, limit) {
      const { rows } = await q.query<{ hold_id: string; charge_id: string; n: string }>(
        `SELECT hold_id::text, charge_id::text, count(*) OVER ()::text AS n FROM hold_pairs
          WHERE household_id = $1 ORDER BY created_at DESC, hold_id LIMIT $2`,
        [householdId, limit],
      );
      return {
        pairs: rows.map((r) => ({ holdId: r.hold_id, chargeId: r.charge_id })),
        count: Number(rows[0]?.n ?? 0),
      };
    },
    async take(householdId, holdId) {
      const { rows } = await q.query<{ charge_id: string }>(
        `DELETE FROM hold_pairs WHERE household_id = $1 AND hold_id = $2 RETURNING charge_id`,
        [householdId, holdId],
      );
      if (!rows[0]) return null;
      await publishPairsChanged(q);
      return { chargeId: rows[0].charge_id };
    },
  };
}
