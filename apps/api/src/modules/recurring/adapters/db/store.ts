import { Money } from "@willowsum/domain-kernel";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { PaymentTerms } from "../../domain/index.ts";
import type {
  RecurringTx,
  StoredHold,
  StoredMark,
  StoredPayment,
  StoredRejection,
} from "../../application/index.ts";
import { enqueueHandOff } from "../queue/job.ts";

/** The recurring schema through the module's own role (migrations/0001_payments.sql). The row policy binds the space; SQL filters it too. */
const PAYMENT_COLUMNS = `id, name, type, frequency, expected_amount::text AS expected_amount, expected_currency AS currency,
  to_char(anchor_date, 'YYYY-MM-DD') AS anchor_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, category_id,
  account_id, subscription, variable, merchant_id, source, to_char(created_on, 'YYYY-MM-DD') AS created_on, version,
  current_amount::text AS current_amount, current_currency, to_char(kept_on, 'YYYY-MM-DD') AS kept_on,
  (SELECT json_agg(json_build_object('until', to_char(t.until_on, 'YYYY-MM-DD'), 'type', t.type,
       'frequency', t.frequency, 'amount', t.expected_amount::text, 'currency', t.expected_currency, 'variable', t.variable,
       'anchorDate', to_char(t.anchor_date, 'YYYY-MM-DD'), 'endDate', to_char(t.end_date, 'YYYY-MM-DD'),
       'categoryId', t.category_id) ORDER BY t.until_on)
     FROM payment_terms t WHERE t.household_id = payments.household_id AND t.payment_id = payments.id) AS former`;

interface PaymentRow {
  id: string;
  name: string;
  type: StoredPayment["type"];
  frequency: StoredPayment["frequency"];
  expected_amount: string;
  currency: string;
  anchor_date: string;
  end_date: string | null;
  category_id: string | null;
  account_id: string | null;
  subscription: boolean;
  variable: boolean;
  merchant_id: string | null;
  source: StoredPayment["source"];
  created_on: string;
  version: number;
  current_amount: string | null;
  current_currency: string | null;
  kept_on: string | null;
  former: (Omit<PaymentTerms, "expected"> & { amount: string; currency: string })[] | null;
}

const payment = (r: PaymentRow): StoredPayment => ({
  id: r.id,
  name: r.name,
  type: r.type,
  frequency: r.frequency,
  expected: Money.of(r.expected_amount, r.currency),
  anchorDate: r.anchor_date,
  endDate: r.end_date,
  categoryId: r.category_id,
  accountId: r.account_id,
  subscription: r.subscription,
  variable: r.variable,
  merchantId: r.merchant_id,
  source: r.source,
  createdOn: r.created_on,
  version: r.version,
  current:
    r.current_amount === null || r.current_currency === null
      ? null
      : Money.of(r.current_amount, r.current_currency),
  keptOn: r.kept_on,
  former: (r.former ?? []).map(({ amount, currency, ...terms }) => ({
    ...terms,
    expected: Money.of(amount, currency),
  })),
});

interface RejectionRow {
  id: string;
  merchant_id: string;
  type: StoredRejection["type"];
  frequency: StoredRejection["frequency"];
  variable: boolean;
  expected_amount: string;
  currency: string;
  transaction_ids: string[];
  created_on: string;
}

const UNIQUE_VIOLATION = "23505";

export function recurringTx(q: HouseholdQueryRunner): RecurringTx {
  return {
    async payments(householdId) {
      const { rows } = await q.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE household_id = $1 ORDER BY name, id`,
        [householdId],
      );
      return rows.map(payment);
    },
    async payment(householdId, id) {
      const { rows } = await q.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE household_id = $1 AND id = $2`,
        [householdId, id],
      );
      return rows[0] ? payment(rows[0]) : null;
    },
    async insertPayment(householdId, p) {
      await q.query(
        `INSERT INTO payments (household_id, id, name, type, frequency, expected_amount, expected_currency, anchor_date, end_date,
           category_id, account_id, subscription, variable, merchant_id, source, created_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          householdId,
          p.id,
          p.name,
          p.type,
          p.frequency,
          p.expected.toDecimalString(),
          p.expected.currency,
          p.anchorDate,
          p.endDate,
          p.categoryId,
          p.accountId,
          p.subscription,
          p.variable,
          p.merchantId,
          p.source,
          p.createdOn,
        ],
      );
    },
    async decisions(householdId) {
      const merchants = await q.query<{ merchant_id: string }>(
        `SELECT merchant_id FROM payments WHERE household_id = $1 AND merchant_id IS NOT NULL`,
        [householdId],
      );
      const { rows } = await q.query<RejectionRow>(
        `SELECT id, merchant_id, type, frequency, variable, expected_amount::text AS expected_amount, expected_currency AS currency,
           transaction_ids::text[] AS transaction_ids, to_char(created_on, 'YYYY-MM-DD') AS created_on
         FROM rejections WHERE household_id = $1`,
        [householdId],
      );
      return {
        merchantIds: new Set(merchants.rows.map((r) => r.merchant_id)),
        rejections: rows.map((r) => ({
          id: r.id,
          merchantId: r.merchant_id,
          type: r.type,
          frequency: r.frequency,
          variable: r.variable,
          expected: Money.of(r.expected_amount, r.currency),
          transactionIds: r.transaction_ids,
          createdOn: r.created_on,
        })),
      };
    },
    async lockMerchant(householdId, merchantId) {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('recurring.merchant:' || $1 || ':' || $2, 0))`,
        [householdId, merchantId],
      );
    },
    async insertRejection(householdId, r) {
      await q.query(
        `INSERT INTO rejections (household_id, id, merchant_id, type, frequency, variable, expected_amount, expected_currency,
           transaction_ids, created_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10)`,
        [
          householdId,
          r.id,
          r.merchantId,
          r.type,
          r.frequency,
          r.variable,
          r.expected.toDecimalString(),
          r.expected.currency,
          r.transactionIds,
          r.createdOn,
        ],
      );
    },
    async moveCategory(householdId, sourceId, targetId) {
      // FR 23: an edit in flight may be adding former terms of this category: wait for it, then the next statement sees them.
      await q.query(
        `SELECT 1 FROM payments WHERE household_id = $1 AND category_id = $2 ORDER BY id FOR UPDATE`,
        [householdId, sourceId],
      );
      // FR 23: the former terms move too; a payment moved in either is returned once (one audit entry), with what
      // moved. `before` reads the rows as they were: RETURNING of the update sees only the new values.
      const { rows } = await q.query<PaymentRow & { present_moved: boolean; former_moved: boolean }>(
        `WITH moved AS (
           UPDATE payment_terms SET category_id = $3 WHERE household_id = $1 AND category_id = $2
           RETURNING payment_id),
         before AS (
           SELECT id AS payment_id, category_id IS NOT DISTINCT FROM $2::uuid AS present_moved,
             id IN (SELECT payment_id FROM moved) AS former_moved
           FROM payments WHERE household_id = $1)
         UPDATE payments SET category_id = CASE WHEN category_id = $2 THEN $3 ELSE category_id END,
           version = version + 1, updated_at = now()
         FROM before
         WHERE household_id = $1 AND before.payment_id = payments.id AND (before.present_moved OR before.former_moved)
         RETURNING ${PAYMENT_COLUMNS}, before.present_moved, before.former_moved`,
        [householdId, sourceId, targetId],
      );
      return rows.map((r) => ({ id: r.id, present: r.present_moved, former: r.former_moved }));
    },
    async categoriesInUse(householdId, ids) {
      const { rows } = await q.query<{ category_id: string }>(
        `SELECT category_id FROM payments WHERE household_id = $1 AND category_id = ANY($2::uuid[])
         UNION SELECT category_id FROM payment_terms WHERE household_id = $1 AND category_id = ANY($2::uuid[])`,
        [householdId, ids],
      );
      return new Set(rows.map((r) => r.category_id));
    },
    async categoryPayments(householdId, categoryId) {
      const { rows } = await q.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT id FROM payments WHERE household_id = $1 AND category_id = $2
           UNION SELECT payment_id FROM payment_terms WHERE household_id = $1 AND category_id = $2) used`,
        [householdId, categoryId],
      );
      return rows[0]?.n ?? 0;
    },
    async lockPayment(householdId, id) {
      const { rows } = await q.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE household_id = $1 AND id = $2 FOR UPDATE`,
        [householdId, id],
      );
      return rows[0] ? payment(rows[0]) : null;
    },
    async marks(householdId) {
      const { rows } = await q.query<{
        id: string;
        payment_id: string;
        due_on: string;
        kind: StoredMark["kind"];
        transaction_id: string | null;
        marked_on: string;
      }>(
        `SELECT id, payment_id, to_char(due_on, 'YYYY-MM-DD') AS due_on, kind, transaction_id,
           to_char(marked_on, 'YYYY-MM-DD') AS marked_on
         FROM charge_marks WHERE household_id = $1 ORDER BY payment_id, due_on`,
        [householdId],
      );
      return rows.map((r) =>
        r.kind === "settled"
          ? {
              id: r.id,
              paymentId: r.payment_id,
              dueOn: r.due_on,
              kind: "settled" as const,
              transactionId: r.transaction_id!,
              markedOn: r.marked_on,
            }
          : {
              id: r.id,
              paymentId: r.payment_id,
              dueOn: r.due_on,
              kind: "skipped" as const,
              markedOn: r.marked_on,
            },
      );
    },
    async saveMark(householdId, m) {
      // One mark per charge: «Зарахувати» replaces «Пропущено» (FR 20). A transaction settles one charge of the space
      // (`charge_marks_by_transaction`): the second one is refused.
      try {
        // A refusal ends the request: the transaction is rolled back, nothing runs after it.
        const { rows } = await q.query<{ id: string }>(
          `INSERT INTO charge_marks (household_id, id, payment_id, due_on, kind, transaction_id, marked_on)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (household_id, payment_id, due_on) DO UPDATE
             SET kind = EXCLUDED.kind, transaction_id = EXCLUDED.transaction_id, marked_on = EXCLUDED.marked_on,
                 updated_at = now()
           RETURNING id`,
          [
            householdId,
            m.id,
            m.paymentId,
            m.dueOn,
            m.kind,
            m.kind === "settled" ? m.transactionId : null,
            m.markedOn,
          ],
        );
        return rows[0]!.id;
      } catch (error) {
        if ((error as { code?: string }).code === UNIQUE_VIOLATION) return null;
        throw error;
      }
    },
    async settledElsewhere(householdId, transactionId) {
      const { rowCount } = await q.query(
        `SELECT 1 FROM charge_marks WHERE household_id = $1 AND transaction_id = $2`,
        [householdId, transactionId],
      );
      return (rowCount ?? 0) > 0;
    },
    async keep(householdId, id, today) {
      const { rows } = await q.query<PaymentRow>(
        `UPDATE payments SET kept_on = $3, version = version + 1, updated_at = now()
         WHERE household_id = $1 AND id = $2
         RETURNING ${PAYMENT_COLUMNS}`,
        [householdId, id, today],
      );
      return rows[0] ? payment(rows[0]) : null;
    },
    async holds(householdId) {
      // FR 13: a few per payment (one per pause or mark); the space's are read with its payments.
      const { rows } = await q.query<{
        id: string;
        payment_id: string;
        kind: StoredHold["kind"];
        starts_on: string;
        ends_on: string | null;
      }>(
        `SELECT id, payment_id, kind, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on
         FROM payment_holds WHERE household_id = $1 ORDER BY payment_id, starts_on, id`,
        [householdId],
      );
      return rows.map((r) => ({
        id: r.id,
        paymentId: r.payment_id,
        kind: r.kind,
        from: r.starts_on,
        until: r.ends_on,
      }));
    },
    async replaceHolds(householdId, paymentId, holds, keptOn) {
      await q.query(`DELETE FROM payment_holds WHERE household_id = $1 AND payment_id = $2`, [
        householdId,
        paymentId,
      ]);
      for (const h of holds)
        await q.query(
          `INSERT INTO payment_holds (household_id, id, payment_id, kind, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5, $6)`,
          [householdId, h.id, paymentId, h.kind, h.from, h.until],
        );
      const { rows } = await q.query<PaymentRow>(
        `UPDATE payments SET kept_on = COALESCE($3::date, kept_on), version = version + 1, updated_at = now()
         WHERE household_id = $1 AND id = $2
         RETURNING ${PAYMENT_COLUMNS}`,
        [householdId, paymentId, keptOn],
      );
      return payment(rows[0]!);
    },
    async setCurrentAmount(householdId, id, before, after, version) {
      // Compare and set: of two reads that find the same change, one writes it (and its audit entry). The version guards
      // against a read from before an edit (FR 23) writing the amount of the terms the user has changed.
      const { rowCount } = await q.query(
        `UPDATE payments SET current_amount = $3::numeric, current_currency = $5, updated_at = now()
         WHERE household_id = $1 AND id = $2 AND current_amount IS NOT DISTINCT FROM $4::numeric AND version = $6`,
        [
          householdId,
          id,
          after.toDecimalString(),
          before === null ? null : before.toDecimalString(),
          after.currency,
          version,
        ],
      );
      return (rowCount ?? 0) > 0;
    },
    async updatePayment(householdId, p, added) {
      if (added)
        await q.query(
          `INSERT INTO payment_terms (household_id, id, payment_id, until_on, type, frequency, expected_amount,
             expected_currency, variable, anchor_date, end_date, category_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            householdId,
            added.id,
            p.id,
            added.until,
            added.type,
            added.frequency,
            added.expected.toDecimalString(),
            added.expected.currency,
            added.variable,
            added.anchorDate,
            added.endDate,
            added.categoryId,
          ],
        );
      const { rows } = await q.query<PaymentRow>(
        `UPDATE payments SET name = $3, type = $4, frequency = $5, expected_amount = $6, expected_currency = $7,
           anchor_date = $8, end_date = $9, category_id = $10, account_id = $11, subscription = $12, variable = $13,
           current_amount = $14::numeric, current_currency = $15, version = version + 1, updated_at = now()
         WHERE household_id = $1 AND id = $2
         RETURNING ${PAYMENT_COLUMNS}`,
        [
          householdId,
          p.id,
          p.name,
          p.type,
          p.frequency,
          p.expected.toDecimalString(),
          p.expected.currency,
          p.anchorDate,
          p.endDate,
          p.categoryId,
          p.accountId,
          p.subscription,
          p.variable,
          p.current?.toDecimalString() ?? null,
          p.current?.currency ?? null,
        ],
      );
      return payment(rows[0]!);
    },
    enqueueHandOff: (handOff) => enqueueHandOff(q, handOff),
  };
}
