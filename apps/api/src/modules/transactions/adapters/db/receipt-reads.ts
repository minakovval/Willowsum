import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/** A transaction as module receipts reads it (BUD-15@import FR 3, FR 12). */
export interface ReceiptTransaction {
  readonly id: string;
  readonly accountId: string;
  readonly date: string;
  /** Signed: an expense is below zero. */
  readonly amount: Money;
  readonly counterparty: string | null;
  /** An expense a receipt can be bound to: shown, no side of a transfer between own accounts. */
  readonly expense: boolean;
}

interface Row {
  id: string;
  account_id: string;
  date: string;
  amount: string;
  currency: string;
  counterparty: string | null;
  expense: boolean;
}

const EXPENSE = `(t.amount < 0 AND NOT t.hidden AND t.transfer_id IS NULL
  AND t.one_sided IS DISTINCT FROM 'marked')`;
const COLUMNS = `t.id, t.account_id, to_char(t.occurred_on, 'YYYY-MM-DD') AS date, t.amount::text AS amount,
  t.currency, t.counterparty, ${EXPENSE} AS expense`;

const transaction = (r: Row): ReceiptTransaction => ({
  id: r.id,
  accountId: r.account_id,
  date: r.date,
  amount: Money.of(r.amount, r.currency),
  counterparty: r.counterparty,
  expense: r.expense,
});

/** The expenses dated within `days` of any of `dates` («Очікує» too; merged into none; not rolled back). */
export async function expensesNear(
  q: ModuleQueryRunner,
  householdId: string,
  dates: readonly string[],
  days: number,
): Promise<ReceiptTransaction[]> {
  if (dates.length === 0) return [];
  const { rows } = await q.query<Row>(
    `SELECT ${COLUMNS} FROM transactions t
      WHERE t.household_id = $1 AND ${EXPENSE} AND t.merged_into IS NULL AND t.rolled_back_at IS NULL
        AND EXISTS (SELECT 1 FROM unnest($2::date[]) AS d(day)
                     WHERE t.occurred_on BETWEEN d.day - $3::int AND d.day + $3::int)
      ORDER BY t.occurred_on, t.id`,
    [householdId, dates, days],
  );
  return rows.map(transaction);
}

/**
 * For each of `ids`, the transaction it stands for now: itself, or the one it was merged into (IMP-06). Deleted and
 * rolled-back transactions are absent.
 */
export async function transactionsStandingFor(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<Map<string, ReceiptTransaction>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<Row & { asked: string }>(
    `WITH RECURSIVE chain AS (
       SELECT id AS asked, id, merged_into FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])
       UNION
       SELECT c.asked, n.id, n.merged_into FROM chain c
         JOIN transactions n ON n.household_id = $1 AND n.id = c.merged_into
     )
     SELECT c.asked, ${COLUMNS} FROM chain c
       JOIN transactions t ON t.household_id = $1 AND t.id = c.id
      WHERE c.merged_into IS NULL AND t.rolled_back_at IS NULL`,
    [householdId, ids],
  );
  return new Map(rows.map((r) => [r.asked, transaction(r)]));
}
