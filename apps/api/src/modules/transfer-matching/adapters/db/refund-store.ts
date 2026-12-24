import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { pairKey, type RefundTx } from "../../application/index.ts";
import { lockPairing } from "./hold-store.ts";
import { dismissedKeys, insertDismissal } from "./dismissal-store.ts";
import { publishPairsChanged } from "./publish.ts";

/** `refund_pairs` through the module's own role (migrations/0001_refund_pairs.sql); the row policy binds the space. */
export function refundTx(q: HouseholdQueryRunner): RefundTx {
  return {
    async pairedIds(householdId) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT refund_id::text AS id FROM refund_pairs WHERE household_id = $1
         UNION SELECT purchase_id::text FROM refund_pairs WHERE household_id = $1
         UNION SELECT hold_id::text FROM hold_pairs WHERE household_id = $1
         UNION SELECT charge_id::text FROM hold_pairs WHERE household_id = $1`,
        [householdId],
      );
      return new Set(rows.map((r) => r.id));
    },
    async insert(householdId, refundId, purchaseId) {
      // IMP-03 FR 12: a transaction is in one pair of any kind (a hold pair too), checked under the pairing lock.
      await lockPairing(q, householdId);
      const held = await q.query(
        `SELECT 1 FROM hold_pairs WHERE household_id = $1 AND (hold_id IN ($2, $3) OR charge_id IN ($2, $3))`,
        [householdId, refundId, purchaseId],
      );
      if (held.rows.length > 0) return false;
      const { rowCount } = await q.query(
        `INSERT INTO refund_pairs (household_id, refund_id, purchase_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [householdId, refundId, purchaseId],
      );
      if (rowCount !== 1) return false;
      await publishPairsChanged(q);
      return true;
    },
    async dismissed(householdId) {
      return dismissedKeys(q, householdId, "refund");
    },
    async dismiss(householdId, purchaseId, refundId) {
      return insertDismissal(q, householdId, "refund", purchaseId, refundId);
    },
    async confirmed(householdId, limit) {
      const { rows } = await q.query<{
        refund_id: string;
        purchase_id: string;
        joined_by_system: boolean;
        n: string;
      }>(
        `SELECT refund_id::text, purchase_id::text, joined_by_system, count(*) OVER ()::text AS n FROM refund_pairs
          WHERE household_id = $1 ORDER BY created_at DESC, refund_id LIMIT $2`,
        [householdId, limit],
      );
      return {
        pairs: rows.map((r) => ({
          refundId: r.refund_id,
          purchaseId: r.purchase_id,
          joinedBySystem: r.joined_by_system,
        })),
        count: Number(rows[0]?.n ?? 0),
      };
    },
    lock: (householdId) => lockPairing(q, householdId),
    async unpaired(householdId) {
      const { rows } = await q.query<{ purchase_id: string; refund_id: string }>(
        `SELECT purchase_id::text, refund_id::text FROM pair_unpairs WHERE household_id = $1`,
        [householdId],
      );
      return new Set(rows.map((r) => pairKey(r.purchase_id, r.refund_id)));
    },
    async recordUnpair(householdId, purchaseId, refundId) {
      await q.query(
        `INSERT INTO pair_unpairs (household_id, purchase_id, refund_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [householdId, purchaseId, refundId],
      );
    },
    async markJoined(householdId, refundId, batchId) {
      await q.query(
        `UPDATE refund_pairs SET joined_by_system = true, joined_batch_id = $3
          WHERE household_id = $1 AND refund_id = $2`,
        [householdId, refundId, batchId],
      );
    },
    async joinedCount(householdId, batchId) {
      const { rows } = await q.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM refund_pairs WHERE household_id = $1 AND joined_batch_id = $2`,
        [householdId, batchId],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async saveCarry(householdId, refundId, carry) {
      await q.query(
        `UPDATE refund_pairs SET carried_version = $3, before_category_id = $4, before_source = $5
          WHERE household_id = $1 AND refund_id = $2`,
        [householdId, refundId, carry.carriedVersion, carry.before.categoryId, carry.before.source],
      );
    },
    async take(householdId, refundId) {
      const { rows } = await q.query<{
        purchase_id: string;
        carried_version: number | null;
        before_category_id: string | null;
        before_source: string | null;
      }>(
        `DELETE FROM refund_pairs WHERE household_id = $1 AND refund_id = $2
         RETURNING purchase_id, carried_version, before_category_id, before_source`,
        [householdId, refundId],
      );
      const r = rows[0];
      if (!r) return null;
      await publishPairsChanged(q);
      return {
        purchaseId: r.purchase_id,
        carry:
          r.carried_version === null || r.before_source === null
            ? null
            : {
                carriedVersion: r.carried_version,
                before: { categoryId: r.before_category_id, source: r.before_source },
              },
      };
    },
  };
}
