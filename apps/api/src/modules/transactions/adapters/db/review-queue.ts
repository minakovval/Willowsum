import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { backfillMerchants, type MerchantSource } from "./merchant.ts";

/**
 * What module merchants reads of «До розбору» for its mode «Мерчанти» (BUD-12@PoC FR 14–16): the queue (shown
 * transactions with `review = 'queued'`, the counter's set) counted and summed in SQL by the merchant stored on the
 * transaction (0023_merchant.sql; row D4) and currency, the ids of the queued transactions of some merchants, and the
 * distinct texts of a group for «Чому <мерчант>». Every read first fills in the merchants of the space's rows that have
 * none yet (`backfillMerchants`). Read only otherwise; every query has the space in its WHERE.
 */

/** The queued transactions of one stored merchant in one currency. `total` is the exact signed sum (NUMERIC as text). */
export interface ReviewQueueSlice {
  /** The merchant's match key; null — no merchant (no counterparty, no description of the bank). */
  readonly merchantKey: string | null;
  /** A text the key was taken from (the merchant is born with the name of it when the space has none for the key yet). */
  readonly sample: string | null;
  readonly currency: string;
  readonly count: number;
  readonly total: string;
  readonly oldest: string;
}

/** The text a stored merchant was taken from. */
const SOURCE_TEXT = `CASE merchant_source WHEN 'counterparty' THEN counterparty WHEN 'bank_description' THEN bank_description END`;

/**
 * The queue by merchant and currency, the oldest slices first, at most `limit`; `more` — there are others beyond
 * them (left out of the groups).
 */
export async function reviewQueueSlices(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
): Promise<{ readonly slices: readonly ReviewQueueSlice[]; readonly more: boolean }> {
  await backfillMerchants(q, householdId);
  const { rows } = await q.query<{
    merchant_key: string | null;
    sample: string | null;
    currency: string;
    n: number;
    total: string;
    oldest: string;
  }>(
    `SELECT merchant_key, min(${SOURCE_TEXT}) AS sample, currency, count(*)::int AS n, sum(amount)::text AS total,
            to_char(min(occurred_on), 'YYYY-MM-DD') AS oldest
       FROM transactions
      WHERE household_id = $1 AND review = 'queued' AND NOT hidden
      GROUP BY merchant_key, currency
      ORDER BY min(occurred_on), merchant_key NULLS FIRST, currency
      LIMIT $2`,
    [householdId, limit + 1],
  );
  return {
    slices: rows.slice(0, limit).map((r) => ({
      merchantKey: r.merchant_key,
      sample: r.sample,
      currency: r.currency,
      count: r.n,
      total: r.total,
      oldest: r.oldest,
    })),
    more: rows.length > limit,
  };
}

/**
 * The queued (shown) transactions whose stored merchant is one of `merchantKeys` — with `none`, also those without one
 * — with their key, by id, after `after` (keyset), at most `limit`; `more` — there are others beyond them.
 */
export async function reviewQueueMembers(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly merchantKeys: readonly string[];
    readonly none: boolean;
    readonly after: string | null;
    readonly limit: number;
  },
): Promise<{
  readonly items: readonly { readonly id: string; readonly merchantKey: string | null }[];
  readonly more: boolean;
}> {
  await backfillMerchants(q, householdId);
  const { rows } = await q.query<{ id: string; merchant_key: string | null }>(
    `SELECT id, merchant_key FROM transactions
      WHERE household_id = $1 AND review = 'queued' AND NOT hidden
        AND (merchant_key = ANY($2::text[]) OR ($3::boolean AND merchant_key IS NULL))
        AND ($4::uuid IS NULL OR id > $4::uuid)
      ORDER BY id
      LIMIT $5`,
    [householdId, query.merchantKeys, query.none, query.after, query.limit + 1],
  );
  return {
    items: rows.slice(0, query.limit).map((r) => ({ id: r.id, merchantKey: r.merchant_key })),
    more: rows.length > query.limit,
  };
}

/** One distinct text of a group of the queue, with how many queued transactions have it. */
export interface ReviewQueueText {
  /** The bank's original description when the transaction has one, else its counterparty. */
  readonly text: string;
  /** Where the merchant of those transactions was taken from. */
  readonly source: MerchantSource;
  readonly count: number;
}

/** At most this many distinct texts of a group are listed; `more` says there are others. */
export const REVIEW_TEXTS_MAX = 100;

/**
 * BUD-12 FR 14 «Чому <мерчант>»: the distinct original descriptions of the queued transactions of some merchants (with
 * `none`, those without one), the most frequent first (ties — by text), at most `REVIEW_TEXTS_MAX`.
 */
export async function reviewQueueTexts(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly merchantKeys: readonly string[]; readonly none: boolean },
): Promise<{ readonly texts: readonly ReviewQueueText[]; readonly more: boolean }> {
  await backfillMerchants(q, householdId);
  const { rows } = await q.query<{ text: string | null; source: MerchantSource; n: number }>(
    `SELECT coalesce(bank_description, counterparty) AS text, merchant_source AS source, count(*)::int AS n
       FROM transactions
      WHERE household_id = $1 AND review = 'queued' AND NOT hidden
        AND (merchant_key = ANY($2::text[]) OR ($3::boolean AND merchant_key IS NULL))
      GROUP BY 1, 2
      ORDER BY n DESC, 1 NULLS LAST, 2
      LIMIT $4`,
    [householdId, query.merchantKeys, query.none, REVIEW_TEXTS_MAX + 1],
  );
  return {
    texts: rows
      .slice(0, REVIEW_TEXTS_MAX)
      .flatMap((r) => (r.text === null ? [] : [{ text: r.text, source: r.source, count: r.n }])),
    more: rows.length > REVIEW_TEXTS_MAX,
  };
}

/** BUD-21@main-flows FR 13: is a shown transaction of the space waiting in the queue. */
export async function isQueued(
  q: ModuleQueryRunner,
  householdId: string,
  transactionId: string,
): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM transactions WHERE household_id = $1 AND id = $2 AND review = 'queued' AND NOT hidden`,
    [householdId, transactionId],
  );
  return rows.length > 0;
}
