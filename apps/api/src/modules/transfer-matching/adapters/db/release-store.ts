import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { PairReleaseTx } from "../../application/index.ts";
import { holdTx, lockPairing } from "./hold-store.ts";
import { refundTx } from "./refund-store.ts";

/** The pairs a rollback takes apart (IMP-16 FR 6): `hold_pairs` and `refund_pairs` through the module's own role. */
export function pairReleaseTx(q: HouseholdQueryRunner): PairReleaseTx {
  return {
    lockPairing: (householdId) => lockPairing(q, householdId),
    async pairsWith(householdId, ids) {
      const holds = await q.query<{ hold_id: string; charge_id: string }>(
        `SELECT hold_id::text, charge_id::text FROM hold_pairs
          WHERE household_id = $1 AND (hold_id = ANY($2::uuid[]) OR charge_id = ANY($2::uuid[]))
          ORDER BY hold_id`,
        [householdId, ids],
      );
      const refunds = await q.query<{ refund_id: string; purchase_id: string }>(
        `SELECT refund_id::text, purchase_id::text FROM refund_pairs
          WHERE household_id = $1 AND (refund_id = ANY($2::uuid[]) OR purchase_id = ANY($2::uuid[]))
          ORDER BY refund_id`,
        [householdId, ids],
      );
      return {
        holds: holds.rows.map((r) => ({ holdId: r.hold_id, chargeId: r.charge_id })),
        refunds: refunds.rows.map((r) => ({ refundId: r.refund_id, purchaseId: r.purchase_id })),
      };
    },
    hold: holdTx(q),
    refund: refundTx(q),
  };
}
