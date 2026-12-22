import { Money } from "@willowsum/domain-kernel";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { ReceiptsTx, StoredReceipt } from "../../application/index.ts";

/**
 * The receipts schema through the module's own role (migrations/0001_receipts.sql). The row policy binds the space;
 * every statement filters by it too.
 */
const COLUMNS = `id, created_by, merchant, to_char(purchased_on, 'YYYY-MM-DD') AS purchased_on, amount::text AS amount,
  currency, restaurant, transaction_id, matched_automatically, rejected_transaction_ids::text[] AS rejected,
  created_at`;

interface Row {
  id: string;
  created_by: string;
  merchant: string;
  purchased_on: string;
  amount: string;
  currency: string;
  restaurant: boolean;
  transaction_id: string | null;
  matched_automatically: boolean;
  rejected: string[];
  created_at: Date;
}

const receipt = (r: Row): StoredReceipt => ({
  id: r.id,
  createdBy: r.created_by,
  merchant: r.merchant,
  purchasedOn: r.purchased_on,
  total: Money.of(r.amount, r.currency),
  restaurant: r.restaurant,
  transactionId: r.transaction_id,
  matchedAutomatically: r.matched_automatically,
  rejectedTransactionIds: r.rejected,
  createdAt: r.created_at.toISOString(),
});

export function receiptsTx(q: HouseholdQueryRunner): ReceiptsTx {
  const many = async (rest: string, values: unknown[]): Promise<StoredReceipt[]> => {
    const { rows } = await q.query<Row>(
      `SELECT ${COLUMNS} FROM receipts WHERE household_id = $1 ${rest}`,
      values,
    );
    return rows.map(receipt);
  };
  return {
    async lock(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('receipts'), hashtext($1))`, [householdId]);
    },
    async insert(householdId, r) {
      await q.query(
        `INSERT INTO receipts (household_id, id, created_by, merchant, purchased_on, amount, currency, restaurant,
                               created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [
          householdId,
          r.id,
          r.createdBy,
          r.merchant,
          r.purchasedOn,
          r.total.amount.toFixed(),
          r.total.currency,
          r.restaurant,
          r.createdAt,
        ],
      );
    },
    async find(householdId, id) {
      const [found] = await many(`AND id = $2`, [householdId, id]);
      return found ?? null;
    },
    page(householdId, { after, limit, unmatchedWith }) {
      return many(
        `AND ($2::uuid[] IS NULL OR transaction_id IS NULL OR transaction_id = ANY($2::uuid[]))
         AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
         ORDER BY created_at DESC, id DESC LIMIT $5`,
        [householdId, unmatchedWith, after?.at ?? null, after?.id ?? null, limit],
      );
    },
    async boundTransactionIds(householdId) {
      const { rows } = await q.query<{ transaction_id: string }>(
        `SELECT transaction_id FROM receipts WHERE household_id = $1 AND transaction_id IS NOT NULL`,
        [householdId],
      );
      return rows.map((r) => r.transaction_id);
    },
    createdSince(householdId, since) {
      return many(`AND created_at >= $2 ORDER BY created_at, id`, [householdId, since]);
    },
    async bind(householdId, id, transactionId, automatically) {
      await q.query(
        `UPDATE receipts SET transaction_id = $3, matched_automatically = $4, updated_at = now()
          WHERE household_id = $1 AND id = $2`,
        [householdId, id, transactionId, automatically],
      );
    },
    async reject(householdId, id, transactionIds) {
      await q.query(
        `UPDATE receipts SET rejected_transaction_ids =
                  ARRAY(SELECT DISTINCT unnest(rejected_transaction_ids || $3::uuid[])), updated_at = now()
          WHERE household_id = $1 AND id = $2`,
        [householdId, id, transactionIds],
      );
    },
  };
}
