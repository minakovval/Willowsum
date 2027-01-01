import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * What module categorization reads of the space's transactions for its category rules (BUD-14@PoC FR 5, FR 7, FR 8):
 * the account, the signed amount in its currency, the date and the counterparty — the bank's description, or as the
 * user typed it. `eligible` — a rule may set its category: shown, no side of a transfer, not split, merged into none.
 */
export interface RuleInput {
  readonly id: string;
  readonly accountId: string;
  readonly date: string;
  readonly amount: string;
  readonly currency: string;
  /** BUD-14@main-flows FR 11: the currency of the purchase when the statement printed its own; null — none. */
  readonly originalCurrency: string | null;
  readonly counterparty: string | null;
  readonly eligible: boolean;
  /** When the transaction was saved (UTC, microseconds): a rule saved later is not its rule (FR 7). */
  readonly createdAt: string;
  /** BUD-21 FR 19: a row of a statement file (source `imported`), for the warning about the history's descriptions. */
  readonly imported: boolean;
  /** BUD-01 FR 4: what the statement printed — the bank's category and the merchant category code; null — none. */
  readonly bankCategory: string | null;
  readonly mcc: string | null;
  /**
   * BUD-21 FR 9: the statement's text of an imported row (the text columns other than the counterparty, as printed);
   * null — a transaction typed by hand. Rule field «Опис» reads it together with the counterparty.
   */
  readonly bankDescription: string | null;
  /**
   * BUD-21@main-flows FR 5 (G7 part 5): the user's table marked the row as a transfer (`table_transfer`) and it still
   * counts — shown, not split, not merged away. Such a row is in the learning set as a transfer, paired or not.
   */
  readonly tableTransfer: boolean;
  /** BUD-21@main-flows FR 5: the names of the row's tags in the order they were given. */
  readonly tags: readonly string[];
}

interface Row {
  id: string;
  account_id: string;
  occurred_on: string;
  amount: string;
  currency: string;
  original_currency: string | null;
  counterparty: string | null;
  eligible: boolean;
  created_at: string;
  imported: boolean;
  bank_category: string | null;
  mcc: string | null;
  bank_description: string | null;
  table_transfer: boolean;
  tag_names: string[];
}

const SELECT = `SELECT id, account_id, to_char(occurred_on, 'YYYY-MM-DD') AS occurred_on, amount::text AS amount,
                       currency, original_currency, counterparty,
                       (NOT hidden AND NOT is_transfer AND NOT is_split AND merged_into IS NULL) AS eligible,
                       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at,
                       (source = 'imported') AS imported, bank_category, mcc, bank_description,
                       (table_transfer AND NOT hidden AND NOT is_split AND merged_into IS NULL) AS table_transfer,
                       ARRAY(SELECT g.name FROM unnest(transactions.tag_ids) WITH ORDINALITY AS u(tag_id, ord)
                               JOIN tags g ON g.household_id = transactions.household_id AND g.id = u.tag_id
                              ORDER BY u.ord) AS tag_names
                  FROM transactions`;

const input = (r: Row): RuleInput => ({
  id: r.id,
  accountId: r.account_id,
  date: r.occurred_on,
  amount: r.amount,
  currency: r.currency,
  originalCurrency: r.original_currency,
  counterparty: r.counterparty,
  eligible: r.eligible,
  createdAt: r.created_at,
  imported: r.imported,
  bankCategory: r.bank_category,
  mcc: r.mcc,
  bankDescription: r.bank_description,
  tableTransfer: r.table_transfer,
  tags: r.tag_names,
});

/**
 * BUD-21@main-flows FR 5 (G7 part 5): the ids of the space's rows the user's table marked as transfers that still
 * count (shown, not split, not merged away), after `after` in id order, at most `limit` — a keyset page.
 */
export async function tableTransferIds(
  q: ModuleQueryRunner,
  householdId: string,
  after: string | null,
  limit: number,
): Promise<string[]> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT id FROM transactions
      WHERE household_id = $1 AND table_transfer AND NOT hidden AND NOT is_split AND merged_into IS NULL
        AND ($2::uuid IS NULL OR id > $2::uuid)
      ORDER BY id LIMIT $3`,
    [householdId, after, limit],
  );
  return rows.map((r) => r.id);
}

/**
 * BUD-01 FR 4, AC10: every distinct counterparty of the space's transactions (the descriptions its merchants are made
 * of); read through `transactions_by_counterparty` (0019_bank_category.sql).
 */
export async function distinctCounterparties(q: ModuleQueryRunner, householdId: string): Promise<string[]> {
  const { rows } = await q.query<{ counterparty: string }>(
    `SELECT DISTINCT counterparty FROM transactions WHERE household_id = $1 AND counterparty IS NOT NULL`,
    [householdId],
  );
  return rows.map((r) => r.counterparty);
}

/** BUD-01 FR 4, AC10: the ids of the space's transactions of any of `counterparties` (by the same index). */
export async function idsOfCounterparties(
  q: ModuleQueryRunner,
  householdId: string,
  counterparties: readonly string[],
): Promise<string[]> {
  if (counterparties.length === 0) return [];
  const { rows } = await q.query<{ id: string }>(
    `SELECT id FROM transactions WHERE household_id = $1 AND counterparty = ANY($2::text[])`,
    [householdId, counterparties],
  );
  return rows.map((r) => r.id);
}

/** The inputs of each existing transaction of `ids` (hidden ones too); the others are absent. */
export async function ruleInputsOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, RuleInput>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<Row>(`${SELECT} WHERE household_id = $1 AND id = ANY($2::uuid[])`, [
    householdId,
    ids,
  ]);
  return new Map(rows.map((r) => [r.id, input(r)]));
}

/**
 * The eligible transactions of the space, newest first (date, then id), at most `limit`; `more` — there are others
 * beyond them.
 */
export async function ruleCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
): Promise<{ readonly items: readonly RuleInput[]; readonly more: boolean }> {
  const { rows } = await q.query<Row>(
    `${SELECT}
      WHERE household_id = $1 AND NOT hidden AND NOT is_transfer AND NOT is_split AND merged_into IS NULL
      ORDER BY occurred_on DESC, id DESC
      LIMIT $2`,
    [householdId, limit + 1],
  );
  return { items: rows.slice(0, limit).map(input), more: rows.length > limit };
}

/** BUD-14@main-flows FR 11: what says where an expense was made. */
export type NearbyExpense = Pick<
  RuleInput,
  "date" | "amount" | "currency" | "originalCurrency" | "counterparty" | "bankDescription" | "mcc"
>;

/**
 * BUD-14@main-flows FR 11: for each of `rows`, by its id, the other imported expenses of its account (shown, no side of a
 * transfer, merged into none) within `days` of its date, at most `limit` before the row and `limit` after it, by
 * (date, id). One query for all the rows; the planner reads each side through `transactions_by_date` (household, date),
 * filtering by the account. A row without neighbours is absent.
 */
export async function expensesAround(
  q: ModuleQueryRunner,
  householdId: string,
  rows: readonly { readonly id: string; readonly accountId: string; readonly date: string }[],
  days: number,
  limit: number,
): Promise<ReadonlyMap<string, readonly NearbyExpense[]>> {
  const side = (from: string, to: string, compare: "<" | ">", order: "ASC" | "DESC") =>
    `(SELECT to_char(occurred_on, 'YYYY-MM-DD') AS date, amount::text AS amount, currency,
             original_currency AS "originalCurrency", counterparty, bank_description AS "bankDescription", mcc
        FROM transactions
       WHERE household_id = $1 AND account_id = a.account_id AND occurred_on BETWEEN ${from} AND ${to}
         AND (occurred_on, id) ${compare} (a.day, a.id)
         AND source = 'imported' AND amount < 0 AND NOT hidden AND NOT is_transfer AND merged_into IS NULL
       ORDER BY occurred_on ${order}, id ${order}
       LIMIT $6)`;
  const around = new Map<string, NearbyExpense[]>();
  if (rows.length === 0) return around;
  const found = await q.query<NearbyExpense & { at: string }>(
    `SELECT a.id AS at, n.*
       FROM unnest($2::uuid[], $3::uuid[], $4::date[]) AS a(id, account_id, day)
      CROSS JOIN LATERAL (${side("a.day - $5::int", "a.day", "<", "DESC")}
      UNION ALL
      ${side("a.day", "a.day + $5::int", ">", "ASC")}) AS n`,
    [householdId, rows.map((r) => r.id), rows.map((r) => r.accountId), rows.map((r) => r.date), days, limit],
  );
  for (const { at, ...expense } of found.rows) {
    const list = around.get(at);
    if (list) list.push(expense);
    else around.set(at, [expense]);
  }
  return around;
}
