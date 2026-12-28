import { exchangeRate, Money, type ExchangeRate } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { transferDate, transferDifference, type OneSidedState } from "../../domain/index.ts";
import type { ObviousFacts } from "../../application/transactions.ts";

/**
 * IMP-03@PoC FR 14, FR 18, FR 20, FR 22 — what «Пари → Односторонні» and «Пари → Підтверджені» read, and the free single
 * transactions module transfer-matching checks for the flag «односторонній переказ». Read only; every query is bound to
 * the space (and to it by the row policy). A transaction rolled back with its import batch is in none.
 */

/** A side as the lists show it: the transaction, its account, signed amount, date and texts. */
export interface PairListSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
}

/** A free single transaction for the check of FR 14, FR 15 (the bank's description in `description` too). */
export interface SingleSide extends PairListSide {
  readonly importBatchId: string | null;
  /** IMP-03@main-flows FR 3 (0026_table_transfer.sql): the user's table marked it as a transfer. */
  readonly tableTransfer?: true;
}

export interface ConfirmedPair {
  /** The transfer's id. */
  readonly id: string;
  readonly outflow: PairListSide;
  readonly inflow: PairListSide;
  /** Edge case 1: the earlier side's date. */
  readonly date: string;
  /** Two currencies: the official rate kept when marked (1 unit of the inflow's currency in the outflow's). */
  readonly rate: ExchangeRate | null;
  /** FIN-03 FR 8: the fee (one currency) or the currency difference (two) the budget counts; null — none. */
  readonly difference: { readonly amount: Money; readonly side: "outflow" | "inflow" } | null;
  /** FR 21: the category chosen for it; null — «Комісії банку». */
  readonly feeCategoryId: string | null;
  /** IMP-03@PoC FR 29: the system joined the pair itself (the mark on «Підтверджені»). */
  readonly joinedBySystem: boolean;
}

export interface OneSidedSide extends PairListSide {
  readonly state: Exclude<OneSidedState, "dismissed">;
  readonly evidence: readonly string[];
}

interface SideRow {
  id: string;
  account_id: string;
  amount: string;
  currency: string;
  occurred_on: string;
  counterparty: string | null;
  description: string | null;
}

const sideOf = (r: SideRow): PairListSide => ({
  transactionId: r.id,
  accountId: r.account_id,
  amount: Money.of(r.amount, r.currency),
  date: r.occurred_on,
  counterparty: r.counterparty,
  description: r.description,
});

const SIDE = `id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, counterparty,
  description`;

/** Free: posted, shown, not split, not merged, in no transfer, not rolled back. */
const FREE = `status = 'posted' AND NOT hidden AND split_mode IS NULL AND merged_into IS NULL AND transfer_id IS NULL
  AND rolled_back_at IS NULL`;

/** Keyset position in the order of `pairingSingles` (newest first, then id): the last row of the previous page. */
export interface SinglesCursor {
  readonly date: string;
  readonly id: string;
}

/**
 * NFR-04@accounts: word fragments in lower case. Kept: a row the user's table marked as a transfer; a positive one with
 * a fragment of `cardPayment`; one with a fragment of `transfer` and a fragment of `ownAccount` — each looked for in
 * the counterparty and both descriptions, whatever the case — by ICU, so also in a database of the «C» locale.
 */
export interface SinglesMarkers {
  readonly transfer: readonly string[];
  readonly ownAccount: readonly string[];
  readonly cardPayment: readonly string[];
}

const SINGLE_TEXT = `lower(concat_ws(' ', counterparty, description, bank_description) COLLATE "und-x-icu")`;

/** The fragments as LIKE patterns: data, never a pattern of their own. */
const patterns = (words: readonly string[]) => words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);

/**
 * FR 14, FR 15: the free transactions that never had a one-sided state (not zero), newest first, at most `limit` — the
 * text compared is the description as typed or imported and the bank's own description (IMP-02 FR 4). `after`: the
 * rows that follow that position in the same order (keyset pages, so the check can cover the whole space). `markers`
 * (NFR-04@accounts, see `SinglesMarkers`): only the rows they keep.
 */
export async function pairingSingles(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
  after?: SinglesCursor,
  markers?: SinglesMarkers,
): Promise<SingleSide[]> {
  const { rows } = await q.query<SideRow & { import_batch_id: string | null; table_transfer: boolean }>(
    `SELECT id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, counterparty,
            NULLIF(concat_ws(' ', description, bank_description), '') AS description, import_batch_id, table_transfer
       FROM transactions
      WHERE household_id = $1 AND ${FREE} AND one_sided IS NULL AND amount <> 0
        AND ($3::date IS NULL OR occurred_on < $3::date OR (occurred_on = $3::date AND id > $4::uuid))
        AND ($5::text[] IS NULL OR table_transfer
             OR (amount > 0 AND ${SINGLE_TEXT} LIKE ANY ($5))
             OR (${SINGLE_TEXT} LIKE ANY ($6::text[]) AND ${SINGLE_TEXT} LIKE ANY ($7::text[])))
      ORDER BY occurred_on DESC, id
      LIMIT $2`,
    [
      householdId,
      limit,
      after?.date ?? null,
      after?.id ?? null,
      markers ? patterns(markers.cardPayment) : null,
      markers ? patterns(markers.transfer) : null,
      markers ? patterns(markers.ownAccount) : null,
    ],
  );
  return rows.map((r) => ({
    ...sideOf(r),
    importBatchId: r.import_batch_id,
    ...(r.table_transfer ? { tableTransfer: true as const } : {}),
  }));
}

/** IMP-03@PoC FR 33: a bulk action of «Односторонні» changed the row: the system joins no pair with it. */
const BLOCKED = `EXISTS (SELECT 1 FROM auto_join_blocks b
                          WHERE b.household_id = transactions.household_id AND b.transaction_id = transactions.id)`;

/**
 * IMP-03@main-flows FR 1, FR 2 (G6 part 3): the free transactions the import batch `batchId` wrote from rows its user's
 * table marked as transfers (0026_table_transfer.sql) — in no transfer, shown, posted, not split, not merged, not zero,
 * not dismissed as «Це не переказ»; a flagged or marked one-sided one too (it may still be paired). Oldest first, at most
 * `limit`. Read only; bound to the space.
 */
export async function tableTransferSides(
  q: ModuleQueryRunner,
  householdId: string,
  batchId: string,
  limit: number,
): Promise<SingleSide[]> {
  const { rows } = await q.query<SideRow & { import_batch_id: string | null }>(
    `SELECT id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, counterparty,
            NULLIF(concat_ws(' ', description, bank_description), '') AS description, import_batch_id
       FROM transactions
      WHERE household_id = $1 AND ${FREE} AND table_transfer AND import_batch_id = $2::uuid AND amount <> 0
        AND (one_sided IS NULL OR one_sided <> 'dismissed') AND NOT ${BLOCKED}
      ORDER BY occurred_on, id
      LIMIT $3`,
    [householdId, batchId, limit],
  );
  return rows.map((r) => ({ ...sideOf(r), importBatchId: r.import_batch_id, tableTransfer: true as const }));
}

/**
 * FR 15 (BUD-01@PoC FR 7, #731): the texts of the transactions `ids` of the space — the counterparty and the description
 * as typed or imported with the bank's own one (as `pairingSingles` reads them) — for the check whether a card's credit
 * reads as its repayment. An id outside the space is absent.
 */
export async function pairingTexts(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<
  {
    readonly transactionId: string;
    readonly counterparty: string | null;
    readonly description: string | null;
  }[]
> {
  if (ids.length === 0) return [];
  const { rows } = await q.query<{ id: string; counterparty: string | null; description: string | null }>(
    `SELECT id, counterparty, NULLIF(concat_ws(' ', description, bank_description), '') AS description
       FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, [...ids]],
  );
  return rows.map((r) => ({ transactionId: r.id, counterparty: r.counterparty, description: r.description }));
}

/** IMP-03@PoC FR 25–27: the facts of `ids`, as they are in this transaction. */
export async function obviousFacts(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<readonly ObviousFacts[]> {
  if (ids.length === 0) return [];
  const { rows } = await q.query<SideRow & { free: boolean; not_transfer: boolean }>(
    `SELECT id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, counterparty,
            NULLIF(concat_ws(' ', description, bank_description), '') AS description,
            (${FREE} AND one_sided IS DISTINCT FROM 'marked') AS free,
            (one_sided IS NOT DISTINCT FROM 'dismissed' OR ${BLOCKED}) AS not_transfer
       FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, [...ids]],
  );
  return rows.map((r) => ({ ...sideOf(r), free: r.free, notTransfer: r.not_transfer }));
}

/** IMP-03@PoC FR 17: how many transfers the system joined in the search of the import batch `batchId`. */
export async function joinedTransferCount(
  q: ModuleQueryRunner,
  householdId: string,
  batchId: string,
): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM transfers WHERE household_id = $1 AND joined_batch_id = $2`,
    [householdId, batchId],
  );
  return rows[0]!.n;
}

/**
 * FR 18, FR 22 «Односторонні»: the flagged and the marked («Це переказ») one-sided transfers that are still free, newest
 * first, at most `limit`, and how many there are in all.
 */
export async function oneSidedTransfers(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
): Promise<{ readonly items: OneSidedSide[]; readonly count: number }> {
  const { rows } = await q.query<
    SideRow & { one_sided: "flagged" | "marked"; one_sided_evidence: string[] | null; rows_in_all: number }
  >(
    `SELECT ${SIDE}, one_sided, one_sided_evidence, count(*) OVER ()::int AS rows_in_all
       FROM transactions
      WHERE household_id = $1 AND ${FREE} AND one_sided IN ('flagged', 'marked')
      ORDER BY occurred_on DESC, id
      LIMIT $2`,
    [householdId, limit],
  );
  return {
    items: rows.map((r) => ({ ...sideOf(r), state: r.one_sided, evidence: r.one_sided_evidence ?? [] })),
    count: rows[0]?.rows_in_all ?? 0,
  };
}

/** FR 18, FR 20 «Підтверджені»: the space's transfers, newest first (by the earlier side), at most `limit`, and all. */
export async function confirmedPairs(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
): Promise<{ readonly items: ConfirmedPair[]; readonly count: number }> {
  const { rows } = await q.query<{
    id: string;
    rate: string | null;
    rate_date: string | null;
    rate_source: string | null;
    fee_category_id: string | null;
    joined_by_system: boolean;
    rows_in_all: number;
    o: SideRow;
    i: SideRow;
  }>(
    `SELECT f.id, f.rate::text AS rate, f.rate_date::text AS rate_date, f.rate_source, f.fee_category_id, f.joined_by_system,
            count(*) OVER ()::int AS rows_in_all,
            json_build_object('id', o.id, 'account_id', o.account_id, 'amount', o.amount::text, 'currency', o.currency,
                              'occurred_on', o.occurred_on::text, 'counterparty', o.counterparty,
                              'description', o.description) AS o,
            json_build_object('id', i.id, 'account_id', i.account_id, 'amount', i.amount::text, 'currency', i.currency,
                              'occurred_on', i.occurred_on::text, 'counterparty', i.counterparty,
                              'description', i.description) AS i
       FROM transfers f
       JOIN transactions o ON o.household_id = f.household_id AND o.id = f.outflow_id
       JOIN transactions i ON i.household_id = f.household_id AND i.id = f.inflow_id
      WHERE f.household_id = $1 AND o.rolled_back_at IS NULL AND i.rolled_back_at IS NULL
      ORDER BY LEAST(o.occurred_on, i.occurred_on) DESC, f.id
      LIMIT $2`,
    [householdId, limit],
  );
  return {
    items: rows.map((r) => {
      const outflow = sideOf(r.o);
      const inflow = sideOf(r.i);
      const rate =
        r.rate === null
          ? null
          : exchangeRate({
              base: inflow.amount.currency,
              quote: outflow.amount.currency,
              rate: r.rate,
              date: r.rate_date!,
              source: r.rate_source!,
            });
      return {
        id: r.id,
        outflow,
        inflow,
        date: transferDate(outflow, inflow),
        rate,
        difference: transferDifference(outflow, inflow, rate),
        feeCategoryId: r.fee_category_id,
        joinedBySystem: r.joined_by_system,
      };
    }),
    count: rows[0]?.rows_in_all ?? 0,
  };
}

/**
 * IMP-03@import FR 24, AC24 — what one half of «Поєднати вручну» reads: `outflow` («Звідки · списання») or `inflow`
 * («Куди · надходження»). The free transactions of that direction only — posted, shown, not split, not merged, in no
 * transfer, not rolled back, not zero and not marked «Це переказ» (a flag of the system stays: FR 14, AC11); `exclude`
 * leaves out more (module transfer-matching's refund and hold pairs). The half's own filters: the period (`from`, `to`,
 * inclusive), the accounts, the amount without its sign (`amountFrom`, `amountTo`; with `amountCurrency` only the rows
 * in that currency are held to it — FR 24's preset filter keeps other currencies) and the text in the counterparty or
 * the description (the bank's own one too), any case. Newest first, at most `limit`. Read only.
 */
export interface ManualSidesQuery {
  readonly direction: "outflow" | "inflow";
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly accountIds?: readonly string[] | undefined;
  readonly amountFrom?: string | undefined;
  readonly amountTo?: string | undefined;
  readonly amountCurrency?: string | undefined;
  readonly search?: string | undefined;
  readonly exclude: readonly string[];
  readonly limit: number;
}

const likeText = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function manualPairSides(
  q: ModuleQueryRunner,
  householdId: string,
  query: ManualSidesQuery,
): Promise<PairListSide[]> {
  const accounts = query.accountIds && query.accountIds.length > 0 ? [...query.accountIds] : null;
  const search = query.search?.trim() ? likeText(query.search.trim()) : null;
  const { rows } = await q.query<SideRow>(
    `SELECT ${SIDE}
       FROM transactions
      WHERE household_id = $1 AND ${FREE} AND one_sided IS DISTINCT FROM 'marked'
        AND CASE WHEN $2::text = 'outflow' THEN amount < 0 ELSE amount > 0 END
        AND ($3::date IS NULL OR occurred_on >= $3::date)
        AND ($4::date IS NULL OR occurred_on <= $4::date)
        AND ($5::uuid[] IS NULL OR account_id = ANY($5::uuid[]))
        AND (($8::text IS NOT NULL AND currency <> $8::text)
             OR (($6::numeric IS NULL OR abs(amount) >= $6::numeric)
                 AND ($7::numeric IS NULL OR abs(amount) <= $7::numeric)))
        AND ($9::text IS NULL OR counterparty ILIKE $9::text OR description ILIKE $9::text
             OR bank_description ILIKE $9::text)
        AND NOT (id = ANY($10::uuid[]))
      ORDER BY occurred_on DESC, id
      LIMIT $11`,
    [
      householdId,
      query.direction,
      query.from ?? null,
      query.to ?? null,
      accounts,
      query.amountFrom ?? null,
      query.amountTo ?? null,
      query.amountCurrency ?? null,
      search,
      [...query.exclude],
      query.limit,
    ],
  );
  return rows.map(sideOf);
}
