import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * IMP-08@main-flows FR 7: which of these operations each of the space's accounts already holds, by the bank's date,
 * amount and currency, with the account's first and last date. Only the space's own rows (`household_id` and its
 * policy), never a rolled-back one or a manual duplicate merged into the bank's row. One query, at most
 * {@link OPERATION_ACCOUNTS_MAX} accounts and {@link OPERATION_ROWS_MAX} operations a call, on the index by account and
 * bank date. Read only; only the accounts' ids, two dates and the positions of the operations asked leave.
 */
export const OPERATION_ACCOUNTS_MAX = 200;
export const OPERATION_ROWS_MAX = 1000;

export interface AskedOperation {
  readonly date: string;
  /** Signed, a decimal string. */
  readonly amount: string;
  readonly currency: string;
}

export interface AccountOperationsHeld {
  readonly accountId: string;
  readonly from: string;
  readonly to: string;
  /** The positions (from 0) of the operations asked that the account holds. */
  readonly held: readonly number[];
}

const BOOKED = `t.household_id = $1 AND t.account_id = a.id AND t.rolled_back_at IS NULL
          AND (t.merged_into IS NULL OR t.source = 'imported')`;

/** Per account: which of the sampled operations it already holds. */
const OPERATION_MATCHES_SQL = `SELECT a.id AS account_id, p.first_date::text AS from_date, p.last_date::text AS to_date,
       ARRAY(
         SELECT (o.n - 1)::int FROM unnest($3::date[], $4::numeric[], $5::text[]) WITH ORDINALITY AS o(day, amount, currency, n)
          WHERE EXISTS (SELECT 1 FROM transactions t
                         WHERE ${BOOKED}
                           AND COALESCE(t.bank_date, t.occurred_on) = o.day
                           AND COALESCE(t.bank_amount, t.amount) = o.amount
                           AND COALESCE(t.bank_currency, t.currency) = o.currency)
          ORDER BY o.n) AS held
  FROM unnest($2::uuid[]) AS a(id)
 CROSS JOIN LATERAL (
   SELECT min(COALESCE(t.bank_date, t.occurred_on)) AS first_date, max(COALESCE(t.bank_date, t.occurred_on)) AS last_date
     FROM transactions t WHERE ${BOOKED}) p
 WHERE p.first_date IS NOT NULL`;

export async function operationMatches(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  asked: readonly AskedOperation[],
): Promise<readonly AccountOperationsHeld[]> {
  // More than the bound is not looked up at all: a partial look could miss the second account that holds the rows.
  if (accountIds.length === 0 || asked.length === 0) return [];
  if (accountIds.length > OPERATION_ACCOUNTS_MAX || asked.length > OPERATION_ROWS_MAX) return [];
  const { rows } = await q.query<{ account_id: string; from_date: string; to_date: string; held: number[] }>(
    OPERATION_MATCHES_SQL,
    [
      householdId,
      [...accountIds],
      asked.map((o) => o.date),
      asked.map((o) => o.amount),
      asked.map((o) => o.currency),
    ],
  );
  return rows.map((r) => ({ accountId: r.account_id, from: r.from_date, to: r.to_date, held: r.held }));
}
