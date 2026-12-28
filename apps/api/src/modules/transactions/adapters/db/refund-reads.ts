import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * IMP-03@PoC FR 5, FR 10 (the refund part) — what module transfer-matching reads to propose and to check «повернення»
 * pairs: a purchase and a later credit of the same account, currency and merchant. Read only; bound to the space (and to
 * it by the row policy). The rule itself (the amount, the 120 days, the score) is transfer-matching's.
 */

/** A purchase or a refund as the rule reads it, with what makes it no side of a pair. */
export interface RefundSideRow {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly importBatchId: string | null;
  readonly counterparty: string | null;
  /** «Опис» as typed or imported; read by `refundSides` (for «Підтверджені»), null in a candidate. */
  readonly description: string | null;
  /** Posted, shown, not split, not merged, in no transfer, not rolled back, not marked as a one-sided transfer. */
  readonly free: boolean;
}

interface Row {
  id: string;
  account_id: string;
  amount: string;
  currency: string;
  occurred_on: string;
  import_batch_id: string | null;
  counterparty: string | null;
  description?: string | null;
  free: boolean;
}

const COLUMNS = `id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, import_batch_id,
  counterparty, description`;

const FREE = `status = 'posted' AND NOT hidden AND split_mode IS NULL AND merged_into IS NULL AND transfer_id IS NULL
  AND rolled_back_at IS NULL AND one_sided IS DISTINCT FROM 'marked'`;

const sideOf = (r: Row): RefundSideRow => ({
  transactionId: r.id,
  accountId: r.account_id,
  amount: Money.of(r.amount, r.currency),
  date: r.occurred_on,
  importBatchId: r.import_batch_id,
  counterparty: r.counterparty,
  description: r.description ?? null,
  free: r.free,
});

/**
 * The candidates with one of the transactions `ids` on a side (IMP-03 FR 26, the check before a join). `daysAround` goes
 * to the step that reads the space: both sides of such a pair are within `window` days of one of `ids`, so only those
 * days are read — not the whole span between the oldest and the newest of `ids` (NFR-04@accounts). `withOneOf` goes to
 * the join.
 */
export const daysAround = (ids: string, window: string) =>
  `AND occurred_on = ANY (ARRAY(SELECT DISTINCT occurred_on + shift
     FROM transactions CROSS JOIN generate_series(-${window}, ${window}) AS shift
    WHERE household_id = $1 AND id = ANY(${ids}::uuid[])))`;
export const withOneOf = (first: string, second: string, ids: string) =>
  `AND (${first}.id = ANY(${ids}::uuid[]) OR ${second}.id = ANY(${ids}::uuid[]))`;

/** The merchant as compared: without case and extra spaces. */
const KEY = (alias: string) => `lower(btrim(regexp_replace(${alias}.counterparty, '\\s+', ' ', 'g')))`;

/**
 * Candidate pairs: a free debit and a free credit of one account and currency, the credit not above the debit, dated
 * from the debit's day to `windowDays` after it, with the same merchant. Newest credit first; at most `limit` pairs.
 */
export async function refundCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly windowDays: number; readonly limit: number; readonly ids?: readonly string[] },
): Promise<{ readonly outflow: RefundSideRow; readonly inflow: RefundSideRow }[]> {
  const { rows } = await q.query<{ o: Row; i: Row }>(
    // The space is read once, then joined: see `transferCandidates` (store.ts).
    `WITH free AS MATERIALIZED (
       SELECT id, account_id, amount, currency, occurred_on, import_batch_id, counterparty,
              ${KEY("t")} AS merchant
         FROM transactions t
        WHERE household_id = $1 AND counterparty IS NOT NULL AND ${FREE}
          ${query.ids ? daysAround("$4", "$2::int") : ""}
     ),
     o AS MATERIALIZED (SELECT * FROM free WHERE amount < 0 AND merchant <> ''),
     i AS MATERIALIZED (SELECT * FROM free WHERE amount > 0)
     SELECT json_build_object('id', o.id, 'account_id', o.account_id, 'amount', o.amount::text, 'currency', o.currency,
                              'occurred_on', o.occurred_on::text, 'import_batch_id', o.import_batch_id,
                              'counterparty', o.counterparty, 'free', true) AS o,
            json_build_object('id', i.id, 'account_id', i.account_id, 'amount', i.amount::text, 'currency', i.currency,
                              'occurred_on', i.occurred_on::text, 'import_batch_id', i.import_batch_id,
                              'counterparty', i.counterparty, 'free', true) AS i
       FROM o
       JOIN i ON i.account_id = o.account_id AND i.currency = o.currency AND i.merchant = o.merchant
      WHERE i.amount <= -o.amount AND i.occurred_on BETWEEN o.occurred_on AND o.occurred_on + $2::int
        ${query.ids ? withOneOf("o", "i", "$4") : ""}
      ORDER BY i.occurred_on DESC, o.id, i.id
      LIMIT $3`,
    [householdId, query.windowDays, query.limit, ...(query.ids ? [query.ids] : [])],
  );
  return rows.map((r) => ({ outflow: sideOf(r.o), inflow: sideOf(r.i) }));
}

/** The sides `ids` (of the space; an unknown or other space's id is absent), each with whether it is free. */
export async function refundSides(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<readonly RefundSideRow[]> {
  const { rows } = await q.query<Row>(
    `SELECT ${COLUMNS}, (${FREE}) AS free FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  return rows.map(sideOf);
}
