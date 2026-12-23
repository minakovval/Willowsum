import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { daysAround, withOneOf } from "./refund-reads.ts";

/**
 * IMP-03@PoC FR 5, FR 11 (the hold part) — what module transfer-matching reads to propose and to check «холд → списання»
 * pairs: a hold (a pending debit) and a later posted debit of the same account, currency and merchant. Read only; bound
 * to the space (and to it by the row policy). The rule itself (the 10 days, the 40 %, the score) is transfer-matching's.
 */

/** A hold or a charge as the rule reads it. */
export interface HoldSideRow {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly importBatchId: string | null;
  readonly counterparty: string | null;
  /** «Опис» as typed or imported (for «Підтверджені»). */
  readonly description: string | null;
  /** The counterparty and the description as one text (for the hold marker words). */
  readonly text: string;
  /** Pending (a hold) or posted (a charge). */
  readonly pending: boolean;
  /** Shown, not split, not merged, in no transfer, not rolled back, not marked as a one-sided transfer. */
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
  description: string | null;
  text: string;
  pending: boolean;
  free: boolean;
}

const FREE = (a: string) => `NOT ${a}.hidden AND ${a}.split_mode IS NULL AND ${a}.merged_into IS NULL
  AND ${a}.transfer_id IS NULL AND ${a}.rolled_back_at IS NULL AND ${a}.one_sided IS DISTINCT FROM 'marked'`;

const SIDE = (
  a: string,
  free = FREE(a),
) => `json_build_object('id', ${a}.id, 'account_id', ${a}.account_id, 'amount', ${a}.amount::text,
  'currency', ${a}.currency, 'occurred_on', ${a}.occurred_on::text, 'import_batch_id', ${a}.import_batch_id,
  'counterparty', ${a}.counterparty, 'description', ${a}.description, 'text', coalesce(${a}.counterparty, '') || ' ' || coalesce(${a}.description, ''),
  'pending', ${a}.status = 'pending', 'free', ${free})`;

const sideOf = (r: Row): HoldSideRow => ({
  transactionId: r.id,
  accountId: r.account_id,
  amount: Money.of(r.amount, r.currency),
  date: r.occurred_on,
  importBatchId: r.import_batch_id,
  counterparty: r.counterparty,
  description: r.description,
  text: r.text,
  pending: r.pending,
  free: r.free,
});

/** The merchant as compared: without case and extra spaces. */
const KEY = (alias: string) => `lower(btrim(regexp_replace(${alias}.counterparty, '\\s+', ' ', 'g')))`;

/**
 * Candidate pairs: a free pending debit and a free posted debit of one account and currency, dated from the hold's day to
 * `windowDays` after it, with the same merchant and an amount within `maxShare` of the hold's (an exact decimal, e.g.
 * `0.4`). Newest charge first; at most `limit` pairs.
 */
export async function holdCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly windowDays: number;
    readonly maxShare: string;
    readonly limit: number;
    readonly ids?: readonly string[];
  },
): Promise<{ readonly hold: HoldSideRow; readonly charge: HoldSideRow }[]> {
  const { rows } = await q.query<{ h: Row; c: Row }>(
    // The space is read once, then joined: see `transferCandidates` (store.ts).
    `WITH free AS MATERIALIZED (
       SELECT id, account_id, amount, currency, occurred_on, import_batch_id, counterparty, description, status,
              ${KEY("t")} AS merchant
         FROM transactions t
        WHERE household_id = $1 AND status IN ('pending', 'posted') AND amount < 0 AND counterparty IS NOT NULL
          AND ${FREE("t")} ${query.ids ? daysAround("$5", "$2::int") : ""}
     ),
     h AS MATERIALIZED (SELECT * FROM free WHERE status = 'pending' AND merchant <> ''),
     c AS MATERIALIZED (SELECT * FROM free WHERE status = 'posted')
     SELECT ${SIDE("h", "true")} AS h, ${SIDE("c", "true")} AS c
       FROM h
       JOIN c ON c.account_id = h.account_id AND c.currency = h.currency AND c.merchant = h.merchant
      WHERE abs(c.amount - h.amount) <= abs(h.amount) * $4::numeric
        AND c.occurred_on BETWEEN h.occurred_on AND h.occurred_on + $2::int
        ${query.ids ? withOneOf("h", "c", "$5") : ""}
      ORDER BY c.occurred_on DESC, h.id, c.id
      LIMIT $3`,
    [householdId, query.windowDays, query.limit, query.maxShare, ...(query.ids ? [query.ids] : [])],
  );
  return rows.map((r) => ({ hold: sideOf(r.h), charge: sideOf(r.c) }));
}

/** The sides `ids` (of the space; an unknown or other space's id is absent). */
export async function holdSides(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<readonly HoldSideRow[]> {
  const { rows } = await q.query<{ j: Row }>(
    `SELECT ${SIDE("t")} AS j FROM transactions t WHERE t.household_id = $1 AND t.id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  return rows.map((r) => sideOf(r.j));
}
