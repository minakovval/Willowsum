import { exchangeRate, Money, type ExchangeRate } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { filterValue } from "../../../../platform/http/list-query.ts";
import { defineList, type AmountGroup } from "../../../../platform/lists/list-engine.ts";
import { z } from "zod";
import {
  manualFieldList,
  type MergeCarried,
  type StoredTransaction,
  type TransactionHandOff,
  type TransactionsTx,
} from "../../application/index.ts";
import { daysAround, withOneOf } from "./refund-reads.ts";
import { obviousFacts } from "./pair-reads.ts";
import {
  REVIEW_STATES,
  TRANSACTION_STATUSES,
  type ReviewState,
  type Split,
  type SplitMode,
  type TransactionStatus,
  transferDate,
  transferDifference,
  transferFee,
  type TransferLink,
  keepsOneOff,
  type OneSidedState,
} from "../../domain/index.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import {
  transactionCreated,
  transactionImportMerged,
  transactionImportUnmerged,
  transactionPairingChanged,
} from "../../events.ts";
import { enqueueHandOff } from "../queue/job.ts";
import { keepDeleted, lockDeleted, noteShownCopies, restoreDeleted } from "./deleted.ts";
import { lockAccounts } from "../../../accounts/index.ts";

/** The transactions schema through the module's own role (migrations/0001_transactions.sql). The row policy binds the space; SQL filters it too. */

const PAIRING_ACTIONS: ReadonlySet<string> = new Set(["not-transfer", "one-sided", "split", "hide", "show"]);

/**
 * A change that writes nothing to the journal but may move the accrued loan interest: a pairing action, or any change of
 * a row that is «Очікує» (a loan's operations are read with it, the journal holds only posted ones).
 */
async function journalSilent(
  q: ModuleQueryRunner,
  householdId: string,
  handOff: TransactionHandOff,
): Promise<boolean> {
  if (PAIRING_ACTIONS.has(handOff.action)) return true;
  // A create and a delete carry the status; another change does only when it changed.
  const status = handOff.audit.find((c) => c.field === "status");
  if (status) return status.before === "pending" || status.after === "pending";
  const { rows } = await q.query(
    `SELECT 1 FROM transactions WHERE household_id = $1 AND id = $2 AND status = 'pending'`,
    [householdId, handOff.transactionId],
  );
  return rows.length > 0;
}

interface Row {
  id: string;
  account_id: string;
  subaccount_id: string;
  amount: string;
  currency: string;
  occurred_on: string;
  counterparty: string | null;
  description: string | null;
  status: TransactionStatus;
  source: "manual" | "imported";
  hidden: boolean;
  split_mode: SplitMode | null;
  split_needs_review: boolean;
  transfer_id: string | null;
  merged_into: string | null;
  note: string | null;
  tag_ids: string[];
  one_off: boolean;
  review: ReviewState | null;
  version: number;
  created_at: Date;
  /** IMP-02 FR 5 (0015_bank_fee.sql): the bank's fee in the amount; null — none. */
  bank_fee: string | null;
  /** The currency the fee was charged in (the row's as imported); set with `bank_fee`. */
  bank_fee_currency: string | null;
  /** IMP-03 FR 14, FR 22 (0018_one_sided_and_fee_category.sql): the one-sided transfer's state; null — none. */
  one_sided: OneSidedState | null;
  one_sided_evidence: string[] | null;
  /** IMP-01 FR 16 (0022_bank_status.sql). */
  bank_status?: "processing" | "failed" | null;
  bank_description?: string | null;
  /** NFR-05@import FR 7 (0021_manual_fields.sql); undefined in a read that does not select it. */
  manual_fields?: string[];
  /** IMP-18@main-flows FR 1 (0024): the table row's fingerprint; `statement_ref` — a statement is a source too. */
  sheet_fingerprint?: string | null;
  superseded_by_bank?: boolean;
  edited_amount?: string | null;
  edited_currency?: string | null;
  edited_date?: string | null;
  statement_ref?: boolean;
  /** FIN-03@poc FR 24 (0033_merge_carried.sql). */
  merge_carried?: MergeCarried | null;
}

interface TransferRow {
  id: string;
  outflow_id: string;
  inflow_id: string;
  rate: string | null;
  rate_date: string | null;
  rate_source: string | null;
  fee_category_id: string | null;
  inflow_amount: string;
  inflow_currency: string;
  inflow_date: string;
  outflow_amount: string;
  outflow_currency: string;
  outflow_date: string;
  inflow_account_id: string;
  outflow_account_id: string;
}

/** A transfer as the API shows it on each side (FR 7, FR 8, edge case 1): the pair, its date and its fee. */
export interface TransferView {
  readonly link: TransferLink;
  readonly date: string;
  readonly fee: Money | null;
  /**
   * FR 8 (owner, 2026-11-26, decision 11): two currencies — the credit actually received less the debit at the kept
   * official rate (negative — a loss, positive — a gain of «Комісії банку»), in the credit's currency; null — one
   * currency (that is `fee`), no difference or no rate.
   */
  readonly currencyDifference: Money | null;
  /** The accounts of the two sides (FIN-03 FR 13: a row shows the account of the other side). */
  readonly outflowAccountId: string;
  readonly inflowAccountId: string;
}

interface PartRow {
  transaction_id: string;
  category_id: string;
  month: string | null;
  amount: string;
  currency: string;
}

// The date as text, so no time zone of the driver touches it. Spaces collapsed: PostgreSQL keeps the first 1 024 bytes
// of a statement in `pg_stat_activity`, and the «FOR UPDATE» at the end of a locking read is looked for there.
const COLUMNS =
  `id, account_id, subaccount_id, amount::text AS amount, currency, occurred_on::text AS occurred_on,
  counterparty, description, status, source, hidden, split_mode, split_needs_review, transfer_id, merged_into, note,
  tag_ids::text[] AS tag_ids, one_off, review, version, created_at, bank_fee::text AS bank_fee,
  bank_fee_currency, one_sided, one_sided_evidence, bank_status, bank_description, manual_fields::text[] AS manual_fields,
  sheet_fingerprint, superseded_by_bank, edited_amount::text AS edited_amount, edited_currency,
  edited_date::text AS edited_date, merge_carried,
  (bank_reference IS NOT NULL OR EXISTS (SELECT 1 FROM transactions twin
                                          WHERE twin.household_id = transactions.household_id
                                            AND twin.merged_into = transactions.id
                                            AND twin.sheet_fingerprint = transactions.sheet_fingerprint)) AS statement_ref`.replace(
    /\s+/g,
    " ",
  );

/** The transfers `ids` (FR 7), read with their two sides (the rate's currencies, the date and the fee). */
export async function transfersOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<Map<string, TransferView>> {
  const byId = new Map<string, TransferView>();
  if (ids.length === 0) return byId;
  const { rows } = await q.query<TransferRow>(
    `SELECT f.id, f.outflow_id, f.inflow_id, f.rate::text AS rate, f.rate_date::text AS rate_date, f.rate_source,
            f.fee_category_id,
            i.amount::text AS inflow_amount, i.currency AS inflow_currency, i.occurred_on::text AS inflow_date, i.account_id AS inflow_account_id,
            o.amount::text AS outflow_amount, o.currency AS outflow_currency, o.occurred_on::text AS outflow_date, o.account_id AS outflow_account_id
       FROM transfers f
       JOIN transactions o ON o.household_id = f.household_id AND o.id = f.outflow_id
       JOIN transactions i ON i.household_id = f.household_id AND i.id = f.inflow_id
      WHERE f.household_id = $1 AND f.id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  for (const r of rows) {
    const outflow = { amount: Money.of(r.outflow_amount, r.outflow_currency), date: r.outflow_date };
    const inflow = { amount: Money.of(r.inflow_amount, r.inflow_currency), date: r.inflow_date };
    const rate =
      r.rate === null
        ? null
        : exchangeRate({
            base: r.inflow_currency,
            quote: r.outflow_currency,
            rate: r.rate,
            date: r.rate_date!,
            source: r.rate_source!,
          });
    const difference =
      outflow.amount.currency === inflow.amount.currency ? null : transferDifference(outflow, inflow, rate);
    byId.set(r.id, {
      link: {
        id: r.id,
        outflowId: r.outflow_id,
        inflowId: r.inflow_id,
        rate,
        feeCategoryId: r.fee_category_id,
      },
      date: transferDate(outflow, inflow),
      fee: transferFee(outflow, inflow),
      currencyDifference: difference?.amount ?? null,
      outflowAccountId: r.outflow_account_id,
      inflowAccountId: r.inflow_account_id,
    });
  }
  return byId;
}

function splitOf(mode: SplitMode | null, needsReview: boolean, parts: readonly PartRow[]): Split | null {
  if (mode === null) return null;
  return {
    mode,
    needsReview,
    parts: parts.map((p) => ({
      categoryId: p.category_id,
      month: p.month,
      amount: Money.of(p.amount, p.currency),
    })),
  };
}

/** The parts of the transactions `ids`, in order (the date as text, as the row's). */
export async function partsOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<Map<string, PartRow[]>> {
  const byTransaction = new Map<string, PartRow[]>();
  if (ids.length === 0) return byTransaction;
  const { rows } = await q.query<PartRow>(
    `SELECT transaction_id, category_id, month::text AS month, amount::text AS amount, currency
       FROM transaction_parts WHERE household_id = $1 AND transaction_id = ANY($2::uuid[])
      ORDER BY transaction_id, position`,
    [householdId, ids],
  );
  for (const r of rows)
    byTransaction.set(r.transaction_id, [...(byTransaction.get(r.transaction_id) ?? []), r]);
  return byTransaction;
}

/** A listed row's split (the route reads the page's parts in one query). */
export function listedSplit(
  row: Record<string, unknown>,
  parts: ReadonlyMap<string, PartRow[]>,
): Split | null {
  return splitOf(
    (row["splitMode"] as SplitMode | null) ?? null,
    row["splitNeedsReview"] === true,
    parts.get(String(row["id"])) ?? [],
  );
}

function stored(r: Row, parts: readonly PartRow[], transfer: TransferLink | null): StoredTransaction {
  return {
    id: r.id,
    accountId: r.account_id,
    subaccountId: r.subaccount_id,
    amount: Money.of(r.amount, r.currency),
    date: r.occurred_on,
    counterparty: r.counterparty,
    description: r.description,
    status: r.status,
    source: r.source,
    hidden: r.hidden,
    split: splitOf(r.split_mode, r.split_needs_review, parts),
    transfer,
    mergedInto: r.merged_into,
    note: r.note,
    tagIds: r.tag_ids,
    oneOff: r.one_off,
    review: r.review,
    version: r.version,
    // As the list engine returns it (the driver's instant, milliseconds), so a row reads the same in both.
    createdAt: r.created_at.toISOString(),
    // IMP-02 FR 5: only an imported row with a fee has one (its journal event has a fee leg, hand-off.ts).
    // In its own currency, never the row's current one: a row moved to another currency keeps the fee as charged.
    ...(r.bank_fee === null || r.bank_fee === undefined || !r.bank_fee_currency
      ? {}
      : { bankFee: Money.of(r.bank_fee, r.bank_fee_currency) }),
    // IMP-03 FR 14, FR 22: the one-sided transfer's state and why it was flagged.
    oneSided:
      r.one_sided === null || r.one_sided === undefined
        ? null
        : { state: r.one_sided, evidence: r.one_sided_evidence ?? [] },
    // IMP-01 FR 16: only an imported row the bank marked has one.
    ...(r.bank_status ? { bankStatus: r.bank_status, bankDescription: r.bank_description ?? null } : {}),
    ...(r.merge_carried ? { mergeCarried: r.merge_carried } : {}),
    // NFR-05@import FR 7: the fields a person changed on an imported row; only when there are any.
    ...(r.manual_fields && r.manual_fields.length > 0
      ? { manualFields: manualFieldList(r.manual_fields) }
      : {}),
    ...(r.superseded_by_bank ? { superseded: true } : {}),
    ...(r.edited_amount || r.edited_date
      ? {
          edited: {
            amount:
              r.edited_amount && r.edited_currency ? Money.of(r.edited_amount, r.edited_currency) : null,
            date: r.edited_date ?? null,
          },
        }
      : {}),
    // IMP-18@main-flows FR 1: the table row's fingerprint, and whether a statement is a source of the row too.
    ...(r.sheet_fingerprint
      ? { sheetFingerprint: r.sheet_fingerprint, statementSource: r.statement_ref === true }
      : {}),
  };
}

/** The columns of a stored transaction and its row as read (for the rollback's own reads, adapters/db/imported.ts). */
export const STORED_COLUMNS = COLUMNS;
export type StoredRowShape = Row;

/** A read row with its split's parts and its transfer. */
export async function storedRow(
  q: ModuleQueryRunner,
  householdId: string,
  row: Row,
): Promise<StoredTransaction> {
  const parts = row.split_mode === null ? [] : ((await partsOf(q, householdId, [row.id])).get(row.id) ?? []);
  const transfer =
    row.transfer_id === null
      ? null
      : ((await transfersOf(q, householdId, [row.transfer_id])).get(row.transfer_id)?.link ?? null);
  return stored(row, parts, transfer);
}

/**
 * IMP-04 FR 8, IMP-16 FR 2: a transaction rolled back with its import batch is out of every read and change of the
 * module — found by none (`find`, `lock`), so a hand-off of it reverses its journal event; only the rollback reads it.
 */
const LIVE = "rolled_back_at IS NULL";

/**
 * NFR-04: locks, without waiting, the rows of `ids` that exist and no other transaction holds; true when that is all of
 * them. For a batch of hand-offs, which must never wait for a row (a user's change and the space's erasure lock
 * transactions before queue rows, the batch the other way round).
 */
export async function lockAllFree(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<boolean> {
  const wanted = [...new Set(ids)];
  const { rowCount } = await q.query(
    `SELECT id FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[]) AND ${LIVE}
      ORDER BY id FOR UPDATE SKIP LOCKED`,
    [householdId, wanted],
  );
  return rowCount === wanted.length;
}

export function transactionsTx(q: ModuleQueryRunner): TransactionsTx {
  const one = async (text: string, values: unknown[]) => {
    const { rows } = await q.query<Row>(text, values);
    const row = rows[0];
    if (!row) return null;
    return storedRow(q, String(values[0]), row);
  };
  /** The parts of `t` replace the stored ones (none when it is not split). */
  const writeParts = async (householdId: string, t: { id: string; split: Split | null }) => {
    await q.query(`DELETE FROM transaction_parts WHERE household_id = $1 AND transaction_id = $2`, [
      householdId,
      t.id,
    ]);
    const parts = t.split?.parts ?? [];
    if (parts.length === 0) return;
    await q.query(
      `INSERT INTO transaction_parts (household_id, transaction_id, position, category_id, month, amount, currency)
       SELECT $1, $2, p.position, p.category_id, p.month, p.amount, p.currency
         FROM unnest($3::smallint[], $4::uuid[], $5::date[], $6::numeric[], $7::text[])
              AS p(position, category_id, month, amount, currency)`,
      [
        householdId,
        t.id,
        parts.map((_, i) => i),
        parts.map((p) => p.categoryId),
        parts.map((p) => p.month),
        parts.map((p) => p.amount.toDecimalString()),
        parts.map((p) => p.amount.currency),
      ],
    );
  };
  return {
    async insert(householdId, t) {
      const row = await one(
        `INSERT INTO transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                   counterparty, description, status, source, version, note, tag_ids, review,
                                   transfer_id, one_off)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::uuid[], $15, $16, $17)
         RETURNING ${COLUMNS}`,
        [
          householdId,
          t.id,
          t.accountId,
          t.subaccountId,
          t.amount.toDecimalString(),
          t.amount.currency,
          t.date,
          t.counterparty,
          t.description,
          t.status,
          t.source,
          t.version,
          t.note,
          [...t.tagIds],
          t.review,
          // FIN-03 FR 1, FR 28: a side of a transfer created in one action, its pair written first (insertTransfer).
          t.transfer?.id ?? null,
          // BUD-06 FR 8: an income or a transfer side keeps no «Одноразова витрата» (any write that makes it one).
          keepsOneOff(t),
        ],
      );
      return row!;
    },
    async provenance(householdId, id) {
      const { rows } = await q.query<{
        source: "manual" | "imported";
        bank_reference: string | null;
        external_id: string | null;
        sheet_fingerprint: string | null;
        created_at: Date;
        manual_fields: string[];
      }>(
        `SELECT source, bank_reference, external_id, sheet_fingerprint, created_at, manual_fields::text[] AS manual_fields
           FROM transactions WHERE household_id = $1 AND id = $2 AND ${LIVE}`,
        [householdId, id],
      );
      const r = rows[0];
      if (!r) return null;
      return {
        source: r.source,
        bankReference: r.bank_reference,
        externalId: r.external_id,
        sheetFingerprint: r.sheet_fingerprint,
        createdAt: r.created_at.toISOString(),
        manualFields: manualFieldList(r.manual_fields),
      };
    },
    find: (householdId, id) =>
      one(`SELECT ${COLUMNS} FROM transactions WHERE household_id = $1 AND id = $2 AND ${LIVE}`, [
        householdId,
        id,
      ]),
    lock: (householdId, id) =>
      one(`SELECT ${COLUMNS} FROM transactions WHERE household_id = $1 AND id = $2 AND ${LIVE} FOR UPDATE`, [
        householdId,
        id,
      ]),
    async lockOnAccount(householdId, accountId) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM transactions
          WHERE household_id = $1 AND account_id = $2 AND ${LIVE} ORDER BY id FOR UPDATE`,
        [householdId, accountId],
      );
      const out: StoredTransaction[] = [];
      for (const row of rows) out.push(await storedRow(q, householdId, row));
      return out;
    },
    async update(householdId, t) {
      // The parts first: the row's read below returns them with it.
      await writeParts(householdId, t);
      const row = await one(
        `UPDATE transactions
            SET account_id = $3, subaccount_id = $4, amount = $5, currency = $6, occurred_on = $7, counterparty = $8,
                description = $9, version = $10, status = $11, hidden = $12, split_mode = $13,
                split_needs_review = $14, transfer_id = $15, merged_into = $16, note = $17,
                tag_ids = $18::uuid[], review = $19, one_off = $20,
                one_sided = CASE WHEN $21::boolean THEN $22 ELSE one_sided END,
                one_sided_evidence = CASE WHEN $21::boolean THEN $23::text[] ELSE one_sided_evidence END,
                manual_fields = CASE WHEN $24::boolean THEN $25::text[] ELSE manual_fields END,
                sheet_fingerprint = CASE WHEN $26::boolean THEN $27 ELSE sheet_fingerprint END,
                -- BUD-12 FR 14 (0023_merchant.sql): a changed counterparty is a merchant to determine again.
                merchant_key = CASE WHEN counterparty IS DISTINCT FROM $8 THEN NULL ELSE merchant_key END,
                merchant_source = CASE WHEN counterparty IS DISTINCT FROM $8 THEN NULL ELSE merchant_source END,
                superseded_by_bank = coalesce($28::boolean, superseded_by_bank),
                merge_carried = CASE WHEN $29::boolean THEN $30::jsonb ELSE merge_carried END,
                -- FIN-03@accounts FR 44 (0029): the first correction of a row stored without the bank's amount keeps it
                -- (the right-hand sides read the row as it was; one corrected before 0029 is not known and stays null).
                bank_amount = CASE WHEN bank_amount IS NULL AND source = 'imported' AND (amount <> $5 OR currency <> $6)
                                    AND NOT ('amount' = ANY (manual_fields)) THEN amount ELSE bank_amount END,
                bank_currency = CASE WHEN bank_amount IS NULL AND source = 'imported' AND (amount <> $5 OR currency <> $6)
                                      AND NOT ('amount' = ANY (manual_fields)) THEN currency ELSE bank_currency END,
                updated_at = now()
          WHERE household_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
        [
          householdId,
          t.id,
          t.accountId,
          t.subaccountId,
          t.amount.toDecimalString(),
          t.amount.currency,
          t.date,
          t.counterparty,
          t.description,
          t.version,
          t.status,
          t.hidden,
          t.split?.mode ?? null,
          t.split?.needsReview ?? false,
          t.transfer?.id ?? null,
          t.mergedInto,
          t.note,
          [...t.tagIds],
          t.review,
          // BUD-06 FR 8: an income or a transfer side keeps no «Одноразова витрата» (any write that makes it one).
          keepsOneOff(t),
          // IMP-03 FR 14, FR 22: a write that names the one-sided state sets it; one that leaves it out keeps it.
          t.oneSided !== undefined,
          t.oneSided?.state ?? null,
          t.oneSided ? [...t.oneSided.evidence] : null,
          // NFR-05@import FR 7: a write that names the fields changed by hand sets them; one that leaves them out keeps them.
          t.manualFields !== undefined,
          t.manualFields ? [...t.manualFields] : null,
          // IMP-18@main-flows FR 1: a write that names the fingerprint sets (or clears) it; one that leaves it out keeps it.
          t.sheetFingerprint !== undefined,
          t.sheetFingerprint ?? null,
          t.superseded ?? null,
          // FIN-03@poc FR 24: a write that names the record sets (or clears) it; one that leaves it out keeps it.
          t.mergeCarried !== undefined,
          t.mergeCarried ? JSON.stringify(t.mergeCarried) : null,
        ],
      );
      return row!;
    },
    async insertTransfer(householdId, link) {
      await q.query(
        `INSERT INTO transfers (household_id, id, outflow_id, inflow_id, rate, rate_date, rate_source, fee_category_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          householdId,
          link.id,
          link.outflowId,
          link.inflowId,
          link.rate?.rate.toString() ?? null,
          link.rate?.date ?? null,
          link.rate?.source ?? null,
          // IMP-03 FR 21: the fee category chosen before «Підтвердити»; null — «Комісії банку».
          link.feeCategoryId ?? null,
        ],
      );
    },
    obviousFacts: (householdId, ids) => obviousFacts(q, householdId, ids),
    async markJoinedBySystem(householdId, id, batchId) {
      await q.query(
        `UPDATE transfers SET joined_by_system = true, joined_batch_id = $3 WHERE household_id = $1 AND id = $2`,
        [householdId, id, batchId],
      );
    },
    async isJoinBlocked(householdId, ids) {
      const { rows } = await q.query(
        `SELECT 1 FROM auto_join_blocks WHERE household_id = $1 AND transaction_id = ANY($2::uuid[]) LIMIT 1`,
        [householdId, [...ids]],
      );
      return rows.length > 0;
    },
    async isPairRefused(householdId, outflowId, inflowId) {
      const { rows } = await q.query(
        `SELECT 1 FROM transfer_dismissals WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3
         UNION ALL SELECT 1 FROM transfer_unpairs WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3`,
        [householdId, outflowId, inflowId],
      );
      return rows.length > 0;
    },
    async insertTransferUnpair(householdId, outflowId, inflowId) {
      await q.query(
        `INSERT INTO transfer_unpairs (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [householdId, outflowId, inflowId],
      );
    },
    async setTransferFeeCategory(householdId, id, categoryId) {
      await q.query(`UPDATE transfers SET fee_category_id = $3 WHERE household_id = $1 AND id = $2`, [
        householdId,
        id,
        categoryId,
      ]);
    },
    async removeTransfer(householdId, id) {
      await q.query(`DELETE FROM transfers WHERE household_id = $1 AND id = $2`, [householdId, id]);
    },
    async duplicatesOf(householdId, id) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM transactions
          WHERE household_id = $1 AND merged_into = $2 AND NOT superseded_by_bank ORDER BY id`,
        [householdId, id],
      );
      return rows.map((r) => r.id);
    },
    async hasMergedInto(householdId, id) {
      const { rows } = await q.query(
        // IMP-01@engine FR 3: a «Невдала» record pointing at the manual one it gave back is no merge.
        `SELECT 1 FROM transactions WHERE household_id = $1 AND merged_into = $2
            AND NOT (superseded_by_bank AND bank_status IS NOT DISTINCT FROM 'failed') LIMIT 1`,
        [householdId, id],
      );
      return rows.length > 0;
    },
    async insertDismissal(householdId, firstId, secondId) {
      const { rowCount } = await q.query(
        `INSERT INTO duplicate_dismissals (household_id, first_id, second_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [householdId, firstId, secondId],
      );
      return (rowCount ?? 0) > 0;
    },
    async hasDoubtful(householdId, firstId, secondId) {
      const { rows } = await q.query(
        `SELECT 1 FROM doubtful_pairs WHERE household_id = $1 AND first_id = $2 AND second_id = $3`,
        [householdId, firstId, secondId],
      );
      return rows.length > 0;
    },
    async insertTransferDismissal(householdId, outflowId, inflowId) {
      const { rowCount } = await q.query(
        `INSERT INTO transfer_dismissals (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [householdId, outflowId, inflowId],
      );
      return (rowCount ?? 0) > 0;
    },
    lockAccounts: (householdId, accountIds) => lockAccounts(q, householdId, accountIds),
    async lockDuplicates(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('transactions.duplicates:' || $1, 0))`, [
        householdId,
      ]);
    },
    async lockFingerprints(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('transactions.fingerprints:' || $1, 0))`, [
        householdId,
      ]);
    },
    async fingerprintHeld(householdId, fingerprint, exceptId) {
      const { rows } = await q.query(
        `SELECT 1 FROM transactions WHERE household_id = $1 AND sheet_fingerprint = $2 AND id <> $3
            AND rolled_back_at IS NULL LIMIT 1`,
        [householdId, fingerprint, exceptId],
      );
      return rows.length > 0;
    },
    async duplicatesForHiding(householdId, id, _accountId, windowDays) {
      // Under the space's lock of duplicates (lockDuplicates, taken first by the caller): the other copy, hidden or
      // changed meanwhile, is seen once that one has committed. With each side's source (FR 17, FR 18).
      const { rows } = await q.query<DuplicateRow & { a_source: Source; b_source: Source }>(
        `${duplicatePairs(LIKE_ONE)} AND $3::uuid IN (a.id, b.id) ORDER BY a.occurred_on, a.id, b.id LIMIT 100`,
        [householdId, windowDays, id],
      );
      return rows.map((r) => {
        const { first, second } = duplicateSides(r);
        return { first: { ...first, source: r.a_source }, second: { ...second, source: r.b_source } };
      });
    },
    async hiddenCopiesOf(householdId, side, windowDays) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT h.id FROM transactions h
          WHERE h.household_id = $1 AND h.hidden AND h.merged_into IS NULL AND h.transfer_id IS NULL
            AND h.source = 'manual' AND h.id <> $2 AND h.account_id = $3 AND h.currency = $4
            AND h.amount = $5::numeric AND abs(h.occurred_on - $6::date) <= $7::int
            AND NOT EXISTS (SELECT 1 FROM duplicate_dismissals d
                             WHERE d.household_id = h.household_id
                               AND d.first_id = least(h.id, $2::uuid) AND d.second_id = greatest(h.id, $2::uuid))
          ORDER BY h.id`,
        [
          householdId,
          side.id,
          side.accountId,
          side.amount.currency,
          side.amount.toDecimalString(),
          side.date,
          windowDays,
        ],
      );
      return rows.map((r) => r.id);
    },
    async pairsOfHidden(householdId, id, windowDays) {
      const { rows } = await q.query<DuplicateRow>(
        `SELECT h.id AS a_id, h.occurred_on::text AS a_date, o.id AS b_id, o.occurred_on::text AS b_date,
                h.account_id, h.amount::text AS amount, h.currency
           FROM transactions h
           JOIN transactions o ON o.household_id = h.household_id AND o.account_id = h.account_id
                              AND o.currency = h.currency AND o.amount = h.amount AND o.id <> h.id
                              AND abs(o.occurred_on - h.occurred_on) <= $3::int
          WHERE h.household_id = $1 AND h.id = $2 AND h.transfer_id IS NULL AND NOT o.hidden AND o.transfer_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM duplicate_dismissals d
                             WHERE d.household_id = h.household_id
                               AND d.first_id = least(h.id, o.id) AND d.second_id = greatest(h.id, o.id))
          ORDER BY o.occurred_on, o.id LIMIT 100`,
        [householdId, id, windowDays],
      );
      // Each pair in the order of the search (the earlier, then the smaller id, first).
      return rows
        .map(duplicateSides)
        .map(({ first, second }) =>
          first.date < second.date ||
          (first.date === second.date && first.transactionId < second.transactionId)
            ? { first, second }
            : { first: second, second: first },
        );
    },
    async remove(householdId, id) {
      // A side of a transfer is never deleted (the route refuses it), so no transfer points at the row.
      await q.query(`DELETE FROM transactions WHERE household_id = $1 AND id = $2`, [householdId, id]);
    },
    enqueueHandOff: async (householdId, handOff) => {
      // #2212: these write nothing to the journal, so no «Проводку записано» tells the readers of the balances.
      if (await journalSilent(q, householdId, handOff))
        await publishEvent(
          { query: (text, values) => q.query(text, values), householdId },
          transactionPairingChanged,
          {},
        );
      await enqueueHandOff({ ...q, householdId }, handOff);
    },
    // DS-03@PoC AC10 (deleted.ts): the copy of a deleted row kept for «Відмінити».
    keepDeleted: (householdId, id, kept) => keepDeleted(q, householdId, id, kept),
    lockDeleted: (householdId, id) => lockDeleted(q, householdId, id),
    noteShownCopies: (householdId, id, shown) => noteShownCopies(q, householdId, id, shown),
    async restoreDeleted(householdId, id) {
      await restoreDeleted(q, householdId, id);
      const row = await this.find(householdId, id);
      if (!row) throw new Error("the restored transaction is not there");
      return row;
    },
    async publishCreated(householdId, transactionId, fileCategoryId) {
      await publishEvent({ ...q, householdId }, transactionCreated, {
        transactionId,
        ...(fileCategoryId === undefined ? {} : { fileCategoryId }),
      });
    },
    async publishImportMerged(householdId, merge) {
      await publishEvent({ ...q, householdId }, transactionImportMerged, merge);
    },
    async publishImportUnmerged(householdId, unmerge) {
      await publishEvent({ ...q, householdId }, transactionImportUnmerged, unmerge);
    },
  };
}

/**
 * IMP-02@PoC FR 4 (S-047 data): what an imported transaction keeps of its statement row, under the names the list
 * selects (`transactionsList`) — the bank's description, the balance after it, the batch, file and row it came from, the
 * original amount and currency, the bank's rate, the value date and the reference. Null for one entered by hand.
 */
export const BANK_FIELDS = {
  bankDescription: "bank_description",
  balanceAfter: "balance_after",
  importBatchId: "import_batch_id",
  importFileId: "import_file_id",
  importRow: "import_row",
  originalAmount: "original_amount",
  originalCurrency: "original_currency",
  exchangeRate: "exchange_rate",
  valueDate: "value_date",
  bankReference: "bank_reference",
  bankFee: "bank_fee",
  bankFeeCurrency: "bank_fee_currency",
  // FIN-03@accounts FR 44: the person's values the bank's completed row differs from.
  editedAmount: "edited_amount",
  editedCurrency: "edited_currency",
  editedDate: "edited_date",
} as const;
export type BankFields = { readonly [K in keyof typeof BANK_FIELDS]: unknown } & {
  readonly currency: unknown;
};

/**
 * The list «Транзакції» on the universal list engine (DAT-01@PoC; FIN-03 FR 13, FR 22): whitelisted filters and sorts,
 * numbered pages of 25, 50 or 100, and the amounts by currency, date and sign for the totals of income, expenses and
 * the difference at the official rate of each transaction's date. «Стан» (FR 22): `status` («Очікує»), `split`
 * («Розділені»), `transfer` («Переказ») and `hidden` («Приховані»; without a `hidden` filter the route lists the shown ones only);
 * «Теги» — `tag` (BUD-13 FR 2); «До розбору» — `review` (BUD-12 FR 2). «Категорії» — `category` — is not a column of this
 * table: the route resolves it through module categorization (`adapters/http/category-filter.ts`).
 */
export const transactionsList = defineList({
  table: "transactions",
  select: {
    id: "id",
    accountId: "account_id",
    amount: "amount",
    currency: "currency",
    date: "occurred_on",
    counterparty: "counterparty",
    description: "description",
    status: "status",
    source: "source",
    hidden: "hidden",
    splitMode: "split_mode",
    splitNeedsReview: "split_needs_review",
    transferId: "transfer_id",
    mergedInto: "merged_into",
    note: "note",
    tagIds: "tag_ids",
    oneOff: "one_off",
    oneSided: "one_sided",
    oneSidedEvidence: "one_sided_evidence",
    review: "review",
    version: "version",
    createdAt: "created_at",
    /** FIN-03 FR 13: the stored merchant (BUD-12 FR 14, 0023_merchant.sql); null source — not determined yet. */
    merchantSource: "merchant_source",
    merchantKey: "merchant_key",
    ...BANK_FIELDS,
  },
  tieBreaker: "id",
  filters: {
    /** «Рахунки» */
    accountId: { column: "account_id", cast: "uuid", value: filterValue.uuid(), operators: ["eq", "in"] },
    /** «Період» */
    date: { column: "occurred_on", cast: "date", value: filterValue.isoDate(), operators: ["gte", "lte"] },
    /** «Тип»: `in` — надходження, `out` — списання. */
    type: { column: "direction", cast: "text", value: z.enum(["in", "out"]), operators: ["eq"] },
    /** «Сума» від / до: the amount without its sign. */
    amount: { column: "magnitude", cast: "numeric", value: filterValue.decimal(), operators: ["gte", "lte"] },
    /** «Мерчант»: the counterparty as typed (the merchants directory comes later). */
    counterparty: {
      column: "counterparty",
      cast: "text",
      value: z.string().min(1).max(200),
      operators: ["eq", "has"],
    },
    /** The search of the list (FR 13): counterparty and description. */
    search: { column: "search_text", cast: "text", value: z.string().min(1).max(200), operators: ["has"] },
    /** «Стан: очікує» — `status.eq:pending`. */
    status: { column: "status", cast: "text", value: z.enum(TRANSACTION_STATUSES), operators: ["eq", "in"] },
    /** «Стан: розділені». */
    split: { column: "is_split", cast: "boolean", value: filterValue.boolean(), operators: ["eq"] },
    /** «Стан: приховані» — `hidden.eq:true`; a rolled-back transaction (IMP-16 FR 2) is in neither. */
    hidden: { column: "listed_hidden", cast: "boolean", value: filterValue.boolean(), operators: ["eq"] },
    /** «Стан: переказ» (FR 22) — `transfer.eq:true`; budgets and reports leave transfers out with `false` (FR 7). */
    transfer: { column: "is_transfer", cast: "boolean", value: filterValue.boolean(), operators: ["eq"] },
    /** «Теги» (BUD-13 FR 2, FR 5): `tag.eq:<id>` — has the tag, `tag.in:<id>,<id>` — any of them. */
    tag: { column: "tag_ids", cast: "uuid", value: filterValue.uuid(), operators: ["eq", "in"], array: true },
    /** «До розбору» (BUD-12 FR 2): `review.eq:queued` with `sort=date` — the queue, oldest first. */
    review: { column: "review", cast: "text", value: z.enum(REVIEW_STATES), operators: ["eq", "in"] },
  },
  // «Дата і час» (FR 13, AC13): the date, then within a day the time it was recorded (`recordedAt`, see the route).
  sorts: { date: "occurred_on", recordedAt: "created_at", amount: "amount", counterparty: "counterparty" },
  defaultSort: { field: "date", direction: "desc" },
  amounts: {
    amountColumn: "amount",
    currencyColumn: "currency",
    rateDate: { column: "occurred_on" },
    bySign: true,
    // FR 13 (owner decision 2026-12-04): both sides of a confirmed transfer or manual pair are out of the totals.
    // The other rows left out (a one-sided transfer, «Переказ») come with each request: adapters/http/list-flow.ts.
    outOfTotalsColumn: "is_transfer",
  },
});

/** One side of a candidate pair (FIN-03 FR 5), as module transfer-matching receives it. */
export interface CandidateSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  /** IMP-08 FR 11: the import batch that wrote it; null — entered by hand. */
  readonly importBatchId: string | null;
}

/**
 * «Не пара» of the pair (o, i). Every new transaction asks for the candidates, so the plain read keeps a bare NOT EXISTS
 * (an anti-join) and no `refused` column: under an OR, or selected, it is a subplan costed per pair. The query is then
 * slower, and on a young table the estimate can pass jit_above_cost: PostgreSQL compiles the query on some of the
 * creates, about 0.4 s each, while the others wait for a connection (FLW-41's load test: 503).
 */
const DISMISSED_PAIR = `EXISTS (SELECT 1 FROM transfer_dismissals d
                     WHERE d.household_id = o.household_id AND d.outflow_id = o.id AND d.inflow_id = i.id)`;
/** «Не пара», or a person took the pair apart (IMP-03@PoC FR 26). */
const REFUSED_PAIR = `(${DISMISSED_PAIR}
              OR EXISTS (SELECT 1 FROM transfer_unpairs u
                          WHERE u.household_id = o.household_id AND u.outflow_id = o.id AND u.inflow_id = i.id))`;

/**
 * The candidate pairs of a space for module transfer-matching (FIN-03 FR 5): a debit and a credit on two accounts (or,
 * IMP-03 FR 2, an exchange: on two wallets of one account in two currencies) within
 * `windowDays`, both posted, shown, not split and in no transfer; in one currency the credit at most the debit and at
 * least `sameCurrencyMinShare` of it (the rule of transfer-matching decides the rest, in two currencies by the rate);
 * never a pair the user called «Не пара» (IMP-03 FR 12). Newest first; at most `limit` pairs.
 * `includeRefused` (FR 26, the obvious-pair rule): the «Не пара» pairs too, each with `refused` — also true for a pair a
 * person took apart: a refused candidate still counts against uniqueness and is never joined by the system.
 * `ids` (FR 26, the check before a join): only the pairs with one of these transactions on a side, read from the days
 * around them.
 */
export async function transferCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly windowDays: number;
    readonly sameCurrencyMinShare: string;
    readonly limit: number;
    readonly includeRefused?: boolean;
    readonly ids?: readonly string[];
  },
): Promise<
  { readonly outflow: CandidateSide; readonly inflow: CandidateSide; readonly refused?: boolean }[]
> {
  const { rows } = await q.query<{
    o_id: string;
    o_account: string;
    o_amount: string;
    o_currency: string;
    o_date: string;
    i_id: string;
    i_account: string;
    i_amount: string;
    i_currency: string;
    i_date: string;
    o_batch: string | null;
    i_batch: string | null;
    refused?: boolean;
  }>(
    // The candidate searches of pairs (this one, refund-reads.ts, hold-reads.ts) join the space's operations with
    // themselves. Without statistics of a space (a first large import before autovacuum) the planner takes such a join
    // for one row and reads the whole space again for each debit. So the space is read once, with every one-sided
    // condition (a further condition on the operations belongs there), and the sides are joined from that copy.
    `WITH free AS MATERIALIZED (
       SELECT id, household_id, account_id, amount, currency, occurred_on, import_batch_id
         FROM transactions
        WHERE household_id = $1 AND status = 'posted' AND NOT hidden AND split_mode IS NULL AND transfer_id IS NULL
          -- IMP-03 FR 22: a one-sided transfer marked «Це переказ» is in no pair.
          AND one_sided IS DISTINCT FROM 'marked' ${query.ids ? daysAround("$5", "$2::int") : ""}
     ),
     -- One row per day of the window, so that the join has the day as a key: with the space alone as the key every debit
     -- is compared with every credit.
     o AS MATERIALIZED (SELECT free.*, occurred_on + shift AS day
                          FROM free CROSS JOIN generate_series(-$2::int, $2::int) AS shift WHERE amount < 0),
     i AS MATERIALIZED (SELECT * FROM free WHERE amount > 0)
     SELECT o.id AS o_id, o.account_id AS o_account, o.amount::text AS o_amount, o.currency AS o_currency,
            o.occurred_on::text AS o_date, i.id AS i_id, i.account_id AS i_account, i.amount::text AS i_amount,
            i.currency AS i_currency, i.occurred_on::text AS i_date, o.import_batch_id AS o_batch,
            i.import_batch_id AS i_batch${query.includeRefused ? `, ${REFUSED_PAIR} AS refused` : ""}
       FROM o
       JOIN i ON i.occurred_on = o.day
      WHERE (i.account_id <> o.account_id OR i.currency <> o.currency)
        AND (i.currency <> o.currency OR (i.amount <= -o.amount AND i.amount >= -o.amount * $3::numeric))
        ${query.includeRefused ? "" : `AND NOT ${DISMISSED_PAIR}`}
        ${query.ids ? withOneOf("o", "i", "$5") : ""}
      ORDER BY least(o.occurred_on, i.occurred_on) DESC, o.id, i.id
      LIMIT $4`,
    [
      householdId,
      query.windowDays,
      query.sameCurrencyMinShare,
      query.limit,
      ...(query.ids ? [query.ids] : []),
    ],
  );
  return rows.map((r) => ({
    ...(query.includeRefused ? { refused: r.refused === true } : {}),
    outflow: {
      transactionId: r.o_id,
      accountId: r.o_account,
      amount: Money.of(r.o_amount, r.o_currency),
      date: r.o_date,
      importBatchId: r.o_batch,
    },
    inflow: {
      transactionId: r.i_id,
      accountId: r.i_account,
      amount: Money.of(r.i_amount, r.i_currency),
      date: r.i_date,
      importBatchId: r.i_batch,
    },
  }));
}

/** IMP-03 FR 24: the transaction «Позначити як переказ» is on, with what makes it no side of a pair. */
export interface ChosenSide extends CandidateSide {
  readonly status: string;
  readonly hidden: boolean;
  readonly split: boolean;
  readonly inTransfer: boolean;
}

/** IMP-03 FR 24: a counterpart candidate, with the texts of its row («опис»). */
export interface CounterpartSide extends CandidateSide {
  readonly counterparty: string | null;
  readonly description: string | null;
}

/**
 * IMP-03@PoC FR 24 («Позначити як переказ» — ручне поєднання): the transaction `transactionId` of the space and the free
 * transactions of the opposite direction that could be its other side — on another account of the space (or another
 * currency of its account: an exchange, FR 2), posted, shown, not split and in no transfer; dated within `windowDays`
 * before or after it; in its currency the pair «debit D, credit C» with D × (1 − `amountShare`) ≤ C ≤ D, whichever side is
 * chosen (owner, 2026-11-27: the difference in one currency is only ever a fee; owner, 2026-11-28: the share is of the
 * debit, so the pair is the same from either side). Chosen a credit C, the debits D are C ≤ D ≤ C ÷ (1 − share) rounded
 * down to the minor unit: compared as D × (1 − share) ≤ C in exact `numeric`, which is the same set for amounts in minor
 * units with no division or rounding (2 000,00 → 2 105,26 EUR). In another currency any amount. A
 * pair the user called «Не пара» stays a candidate: «Не пара» stops the proposals (FR 12), not the user's own choice.
 * Ordered by the days apart, then by the difference of the amounts (one currency first), then date and id; at most
 * `limit`. Null `chosen` — no such transaction in the space (another space's answers the same, П-5). Read only.
 */
export async function counterpartCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  transactionId: string,
  query: { readonly windowDays: number; readonly amountShare: string; readonly limit: number },
): Promise<{ readonly chosen: ChosenSide | null; readonly items: CounterpartSide[] }> {
  const found = await q.query<{
    id: string;
    account_id: string;
    amount: string;
    currency: string;
    occurred_on: string;
    import_batch_id: string | null;
    status: string;
    hidden: boolean;
    split: boolean;
    in_transfer: boolean;
  }>(
    `SELECT id, account_id, amount::text AS amount, currency, occurred_on::text AS occurred_on, import_batch_id, status,
            hidden, split_mode IS NOT NULL AS split, transfer_id IS NOT NULL AS in_transfer
       FROM transactions WHERE household_id = $1 AND id = $2`,
    [householdId, transactionId],
  );
  const row = found.rows[0];
  if (!row) return { chosen: null, items: [] };
  const chosen: ChosenSide = {
    transactionId: row.id,
    accountId: row.account_id,
    amount: Money.of(row.amount, row.currency),
    date: row.occurred_on,
    importBatchId: row.import_batch_id,
    status: row.status,
    hidden: row.hidden,
    split: row.split,
    inTransfer: row.in_transfer,
  };
  if (chosen.amount.isZero()) return { chosen, items: [] };
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    amount: string;
    currency: string;
    occurred_on: string;
    import_batch_id: string | null;
    counterparty: string | null;
    description: string | null;
  }>(
    `SELECT c.id, c.account_id, c.amount::text AS amount, c.currency, c.occurred_on::text AS occurred_on,
            c.import_batch_id, c.counterparty, c.description
       FROM transactions c
      WHERE c.household_id = $1 AND c.id <> $2
        AND sign(c.amount) = -sign($3::numeric)
        AND (c.account_id <> $4 OR c.currency <> $5)
        AND c.status = 'posted' AND NOT c.hidden AND c.split_mode IS NULL AND c.transfer_id IS NULL
        AND c.one_sided IS DISTINCT FROM 'marked'
        AND c.occurred_on BETWEEN $6::date - $7::int AND $6::date + $7::int
        AND (c.currency <> $5
             OR CASE WHEN $3::numeric < 0
                     THEN abs(c.amount) BETWEEN abs($3::numeric) * (1 - $8::numeric) AND abs($3::numeric)
                     ELSE abs(c.amount) >= abs($3::numeric) AND abs(c.amount) * (1 - $8::numeric) <= abs($3::numeric) END)
      ORDER BY abs(c.occurred_on - $6::date),
               CASE WHEN c.currency = $5 THEN abs(abs(c.amount) - abs($3::numeric)) END NULLS LAST,
               c.occurred_on, c.id
      LIMIT $9`,
    [
      householdId,
      transactionId,
      row.amount,
      row.account_id,
      row.currency,
      row.occurred_on,
      query.windowDays,
      query.amountShare,
      query.limit,
    ],
  );
  return {
    chosen,
    items: rows.map((r) => ({
      transactionId: r.id,
      accountId: r.account_id,
      amount: Money.of(r.amount, r.currency),
      date: r.occurred_on,
      importBatchId: r.import_batch_id,
      counterparty: r.counterparty,
      description: r.description,
    })),
  };
}

/** The duplicates merged into each of `ids` (FIN-03 FR 11: «Об'єднано»), in the order of their ids. */
export async function mergedOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const byKept = new Map<string, string[]>();
  if (ids.length === 0) return byKept;
  const { rows } = await q.query<{ id: string; merged_into: string }>(
    `SELECT id, merged_into FROM transactions
      WHERE household_id = $1 AND merged_into = ANY($2::uuid[]) AND NOT superseded_by_bank ORDER BY id`,
    [householdId, ids],
  );
  for (const r of rows) byKept.set(r.merged_into, [...(byKept.get(r.merged_into) ?? []), r.id]);
  return byKept;
}

/** The bank's fields (`BANK_FIELDS`) of the transactions `ids` of the space, by the primary key; one query. */
export async function bankFieldsOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<Map<string, BankFields>> {
  const byId = new Map<string, BankFields>();
  if (ids.length === 0) return byId;
  const columns = Object.entries(BANK_FIELDS)
    .map(([name, column]) => `${column} AS "${name}"`)
    .join(", ");
  const { rows } = await q.query<BankFields & { id: string }>(
    `SELECT id, currency, ${columns} FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  for (const r of rows) byId.set(r.id, r);
  return byId;
}

/** One side of a possible duplicate (FIN-03 FR 12), as module duplicate-matching receives it. */
export interface DuplicateSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  /** FIN-03@main-flows FR 5: the text of the record, for the list of pairs (absent before the read adds them). */
  readonly counterparty?: string | null;
  readonly description?: string | null;
  /** …and where it came from: by hand, or a file and its row (both null without a file). */
  readonly source?: Source;
  readonly importFileId?: string | null;
  readonly importRow?: number | null;
}

interface DuplicateRow {
  a_id: string;
  a_date: string;
  b_id: string;
  b_date: string;
  account_id: string;
  amount: string;
  currency: string;
}

const duplicateSides = (r: DuplicateRow): { first: DuplicateSide; second: DuplicateSide } => {
  const side = (transactionId: string, date: string) => ({
    transactionId,
    accountId: r.account_id,
    amount: Money.of(r.amount, r.currency),
    date,
  });
  return { first: side(r.a_id, r.a_date), second: side(r.b_id, r.b_date) };
};

type Source = StoredTransaction["source"];

/**
 * Two shown transactions on one account with the same amount and currency within `windowDays`, neither a side of a
 * transfer, the pair not «Не дубль» (FIN-03 FR 12), and not two of one imported file in the same state (the bank wrote
 * two operations; one «Очікує» and one posted of a file is one operation shown twice; two files, also of one batch, can
 * be a pair); a merged duplicate is hidden, so never one. `a` is the earlier
 * (then the smaller id). The rule of duplicate-matching decides the rest. `$1` is the space, `$2` the window; `only`: a
 * further condition on the operations read.
 * The space is read once and nothing is joined: without statistics of a space (a first large import before autovacuum)
 * the planner takes a join of its operations with themselves for one row and compares each operation with every other.
 * So each operation takes those of its account, currency and amount that follow it within the window.
 */
const duplicatePairs = (only = "") => `
  WITH near AS MATERIALIZED (
    SELECT id, account_id, amount, currency, occurred_on, import_batch_id, import_file_id, status, bank_status, source,
           array_agg(id) OVER w AS ids, array_agg(occurred_on) OVER w AS dates,
           array_agg(import_batch_id) OVER w AS batches, array_agg(import_file_id) OVER w AS files,
           array_agg(status) OVER w AS statuses, array_agg(bank_status) OVER w AS bank_statuses,
           array_agg(source) OVER w AS sources
      FROM transactions
     WHERE household_id = $1 AND NOT hidden AND transfer_id IS NULL ${only}
    WINDOW w AS (PARTITION BY account_id, currency, amount ORDER BY occurred_on
                 RANGE BETWEEN CURRENT ROW AND make_interval(days => $2::int) FOLLOWING)
  )
  SELECT a.id AS a_id, a.occurred_on::text AS a_date, b.id AS b_id, b.occurred_on::text AS b_date,
         a.account_id, a.amount::text AS amount, a.currency, a.source AS a_source, b.source AS b_source
    FROM near a
   CROSS JOIN LATERAL unnest(a.ids, a.dates, a.batches, a.files, a.statuses, a.bank_statuses, a.sources)
         AS b (id, occurred_on, import_batch_id, import_file_id, status, bank_status, source)
   WHERE (b.occurred_on, b.id) > (a.occurred_on, a.id)
     AND (a.import_file_id = b.import_file_id AND a.status = b.status
          AND a.bank_status IS NOT DISTINCT FROM b.bank_status) IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM duplicate_dismissals d
                      WHERE d.household_id = $1 AND d.first_id = least(a.id, b.id) AND d.second_id = greatest(a.id, b.id))`;

/** The pairs of one operation are among those of its account, currency and amount: only they are read for `$3`. */
const LIKE_ONE = `AND (account_id, currency, amount) =
           (SELECT account_id, currency, amount FROM transactions WHERE household_id = $1 AND id = $3::uuid)`;

/** The same for several operations. */
const LIKE_ANY = `AND (account_id, currency, amount) IN
           (SELECT account_id, currency, amount FROM transactions WHERE household_id = $1 AND id = ANY($3::uuid[]))`;

/**
 * BUD-12 (owner, 2027-01-01): which of `ids` are a side of an open «Можливий дубль» pair — one the search finds, or a
 * stored doubtful one (IMP-04@main-flows AC12) whose two sides are shown and that is not «Не дубль». Read only.
 */
export async function possibleDuplicateIds(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
  windowDays: number,
): Promise<ReadonlySet<string>> {
  const { rows } = await q.query<{ a_id: string; b_id: string }>(
    `SELECT a_id, b_id FROM (${duplicatePairs(LIKE_ANY)} AND (a.id = ANY($3::uuid[]) OR b.id = ANY($3::uuid[]))) found
     UNION
     SELECT d.first_id, d.second_id
       FROM doubtful_pairs d
       JOIN transactions a ON a.household_id = d.household_id AND a.id = d.first_id
                          AND NOT a.hidden AND a.merged_into IS NULL AND a.rolled_back_at IS NULL
       JOIN transactions b ON b.household_id = d.household_id AND b.id = d.second_id
                          AND NOT b.hidden AND b.merged_into IS NULL AND b.rolled_back_at IS NULL
      WHERE d.household_id = $1 AND (d.first_id = ANY($3::uuid[]) OR d.second_id = ANY($3::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM duplicate_dismissals x
                         WHERE x.household_id = d.household_id AND x.first_id = d.first_id AND x.second_id = d.second_id)
        AND $2::int >= 0`,
    [householdId, windowDays, ids],
  );
  const asked = new Set(ids);
  return new Set(rows.flatMap((r) => [r.a_id, r.b_id]).filter((id) => asked.has(id)));
}

/**
 * FIN-03@PoC FR 13: the space's inflows that may be a refund — not split (an inflow is split over income categories
 * only) and in no transfer; whether one is, its category says (module categorization).
 */
export async function possibleRefunds(q: ModuleQueryRunner, householdId: string): Promise<string[]> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT id FROM transactions
      WHERE household_id = $1 AND amount > 0 AND split_mode IS NULL AND transfer_id IS NULL
        AND one_sided IS DISTINCT FROM 'marked'`,
    [householdId],
  );
  return rows.map((r) => r.id);
}

/** IMP-04@main-flows AC12: why a stored pair is doubtful; `amountDifference` — the second's amount minus the first's. */
export interface StoredDoubt {
  readonly reason: "date" | "amount" | "ambiguous" | "refund" | "transfer";
  readonly amountDifference?: Money;
}

type StoredRow = DuplicateRow & {
  reason: StoredDoubt["reason"];
  difference: string | null;
  b_amount: string;
};

/**
 * The stored doubtful pairs that are still open, newest first, at most `limit`. The pairs and their operations are two
 * reads joined here: in one statement the planner, without statistics of a space, reads the space again for each pair.
 */
async function storedDoubtful(
  q: ModuleQueryRunner,
  householdId: string,
  limit: number,
  importBatchId?: string,
): Promise<StoredRow[]> {
  const { rows: pairs } = await q.query<{
    first_id: string;
    second_id: string;
    reason: StoredDoubt["reason"];
    difference: string | null;
  }>(
    `SELECT d.first_id, d.second_id, d.reason, d.amount_difference::text AS difference
       FROM doubtful_pairs d
      WHERE d.household_id = $1 AND ($2::uuid IS NULL OR d.import_batch_id = $2::uuid)
        AND NOT EXISTS (SELECT 1 FROM duplicate_dismissals x
                         WHERE x.household_id = d.household_id AND x.first_id = d.first_id AND x.second_id = d.second_id)`,
    [householdId, importBatchId ?? null],
  );
  if (pairs.length === 0) return [];
  const { rows: sides } = await q.query<{
    id: string;
    date: string;
    account_id: string;
    amount: string;
    currency: string;
  }>(
    `SELECT id, occurred_on::text AS date, account_id, amount::text AS amount, currency
       FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[])
        AND NOT hidden AND merged_into IS NULL AND rolled_back_at IS NULL`,
    [householdId, [...new Set(pairs.flatMap((p) => [p.first_id, p.second_id]))]],
  );
  const shown = new Map(sides.map((side) => [side.id, side]));
  const open = pairs.flatMap((p): StoredRow[] => {
    const first = shown.get(p.first_id);
    const second = shown.get(p.second_id);
    if (!first || !second) return [];
    return [
      {
        a_id: p.first_id,
        a_date: first.date,
        b_id: p.second_id,
        b_date: second.date,
        account_id: first.account_id,
        amount: first.amount,
        currency: first.currency,
        reason: p.reason,
        difference: p.difference,
        b_amount: second.amount,
      },
    ];
  });
  // Dates and uuids as text sort as the database sorts them.
  const newer = (r: StoredRow) => (r.a_date > r.b_date ? r.a_date : r.b_date);
  const before = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return open
    .sort((x, y) => before(newer(y), newer(x)) || before(x.a_id, y.a_id) || before(x.b_id, y.b_id))
    .slice(0, limit);
}

/**
 * The possible duplicates of a space for module duplicate-matching: newest first, at most `limit` pairs — the pairs the
 * search finds, and (IMP-04@main-flows AC12) the doubtful pairs an import stored (`doubt`) that are still open: both
 * sides shown (not hidden, merged or rolled back) and the pair not «Не дубль».
 */
export async function duplicateCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly windowDays: number;
    readonly limit: number;
    readonly importBatchId?: string;
    /** Each side also says where it came from (`source`, `importFileId`, `importRow`). */
    readonly withOrigin?: boolean;
  },
): Promise<
  { readonly first: DuplicateSide; readonly second: DuplicateSide; readonly doubt?: StoredDoubt }[]
> {
  // FIN-03@main-flows FR 5 (G5): with a batch, the pairs one of whose sides the import batch wrote — the same records
  // «До розбору» shows, so a decision there closes the import's item (nothing is stored twice).
  const { rows } = await q.query<DuplicateRow>(
    `${duplicatePairs()} AND ($4::uuid IS NULL OR a.import_batch_id = $4::uuid OR b.import_batch_id = $4::uuid)
     ORDER BY b.occurred_on DESC, a.occurred_on DESC, a.id, b.id LIMIT $3`,
    [householdId, query.windowDays, query.limit, query.importBatchId ?? null],
  );
  const stored = await storedDoubtful(q, householdId, query.limit, query.importBatchId);
  const found = rows.map(duplicateSides);
  const doubtful = stored.map((r) => {
    const a = Money.of(r.amount, r.currency);
    const b = Money.of(r.b_amount, r.currency);
    const side = (transactionId: string, date: string, amount: Money) => ({
      transactionId,
      accountId: r.account_id,
      amount,
      date,
    });
    return {
      first: side(r.a_id, r.a_date, a),
      second: side(r.b_id, r.b_date, b),
      doubt: {
        reason: r.reason,
        ...(r.difference !== null ? { amountDifference: Money.of(r.difference, r.currency) } : {}),
      },
    };
  });
  // Both lists newest first; a stored pair the search finds too (the same amount within 3 days) is the search's once.
  const keyOf = (p: { first: DuplicateSide; second: DuplicateSide }) =>
    [p.first.transactionId, p.second.transactionId].sort().join(":");
  const seen = new Set(found.map(keyOf));
  const all: { first: DuplicateSide; second: DuplicateSide; doubt?: StoredDoubt }[] = [
    ...found,
    ...doubtful.filter((p) => !seen.has(keyOf(p))),
  ];
  const newest = (p: (typeof all)[number]) => (p.first.date > p.second.date ? p.first.date : p.second.date);
  all.sort((x, y) => (newest(x) < newest(y) ? 1 : newest(x) > newest(y) ? -1 : 0));
  const kept = all.slice(0, query.limit);
  // FIN-03@main-flows FR 5: the text and the origin of both sides, read once for the pairs kept.
  const ids = [...new Set(kept.flatMap((p) => [p.first.transactionId, p.second.transactionId]))];
  if (ids.length === 0) return kept;
  const texts = await q.query<{
    id: string;
    counterparty: string | null;
    description: string | null;
    source: Source;
    import_file_id: string | null;
    import_row: number | null;
  }>(
    `SELECT id, counterparty, description, source, import_file_id, import_row
       FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  const textOf = new Map(texts.rows.map((r) => [r.id, r]));
  const withText = (s: DuplicateSide): DuplicateSide => ({
    ...s,
    counterparty: textOf.get(s.transactionId)?.counterparty ?? null,
    description: textOf.get(s.transactionId)?.description ?? null,
    ...(query.withOrigin ? originFacts(textOf.get(s.transactionId)) : {}),
  });
  const originFacts = (r: (typeof texts.rows)[number] | undefined) =>
    r ? { source: r.source, importFileId: r.import_file_id, importRow: r.import_row } : {};
  return kept.map((p) => ({ ...p, first: withText(p.first), second: withText(p.second) }));
}

/**
 * BUD-01@PoC FR 12: of `ids`, the categories a split part of the space has — of any transaction, hidden or not (a
 * part keeps its category until the split is removed). Read only.
 */
export async function categoriesInParts(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await q.query<{ id: string }>(
    // IMP-03@PoC FR 21: the fee category chosen for a pair holds it too.
    `SELECT category_id AS id FROM transaction_parts WHERE household_id = $1 AND category_id = ANY($2::uuid[])
     UNION
     SELECT fee_category_id FROM transfers WHERE household_id = $1 AND fee_category_id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * BUD-02@PoC FR 23, AC 19: how many split transactions of the space (hidden ones too, not rolled back) have a part with
 * the category — one transaction once, however many of its parts have it. Read only; one aggregate in the space.
 */
export async function transactionsWithPartIn(
  q: ModuleQueryRunner,
  householdId: string,
  categoryId: string,
): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(DISTINCT p.transaction_id)::int AS n
       FROM transaction_parts p
       JOIN transactions t ON t.household_id = p.household_id AND t.id = p.transaction_id
      WHERE p.household_id = $1 AND p.category_id = $2 AND t.rolled_back_at IS NULL`,
    [householdId, categoryId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * FIN-03@PoC FR 22 «Категорії» (BUD-01@PoC AC 20, BUD-02@PoC AC 19 «Показати транзакції»): the split transactions of
 * the space with a part in one of `categoryIds` — each once — at most `limit` (index `transaction_parts_category`). Read
 * only; the list's own conditions (shown, not rolled back) are the list query's.
 */
export async function splitTransactionsIn(
  q: ModuleQueryRunner,
  householdId: string,
  categoryIds: readonly string[],
  limit: number,
): Promise<string[]> {
  if (categoryIds.length === 0) return [];
  const { rows } = await q.query<{ id: string }>(
    `SELECT DISTINCT transaction_id AS id FROM transaction_parts
      WHERE household_id = $1 AND category_id = ANY($2::uuid[]) LIMIT $3::int`,
    [householdId, categoryIds, limit],
  );
  return rows.map((r) => r.id);
}

/**
 * What module budget counts of the space's transactions in a period (BUD-02@PoC FR 12): the transactions of these
 * accounts dated in [from, to] — pending ones too; not hidden, not a merged duplicate, not a side of a transfer between
 * own accounts — with the parts of a split one; a split «На кілька місяців» by the months of its parts, whatever its
 * date. Read only; amounts signed, in their own currency.
 */
export async function budgetRows(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  from: string,
  to: string,
): Promise<
  {
    id: string;
    accountId: string;
    amount: Money;
    date: string;
    parts: { categoryId: string; month: string | null; amount: Money }[] | null;
    oneOff: boolean;
  }[]
> {
  if (accountIds.length === 0) return [];
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    amount: string;
    currency: string;
    date: string;
    split_mode: string | null;
    parts: { categoryId: string; month: string | null; amount: string }[] | null;
    one_off: boolean;
  }>(
    `SELECT t.id, t.account_id, t.amount::text AS amount, t.currency, to_char(t.occurred_on, 'YYYY-MM-DD') AS date,
            t.split_mode, t.one_off,
            (SELECT json_agg(json_build_object('categoryId', p.category_id, 'month', to_char(p.month, 'YYYY-MM-DD'),
                                               'amount', p.amount::text) ORDER BY p.position)
               FROM transaction_parts p WHERE p.household_id = t.household_id AND p.transaction_id = t.id) AS parts
       FROM transactions t
      WHERE t.household_id = $1 AND t.account_id = ANY($2::uuid[]) AND NOT t.hidden AND t.merged_into IS NULL
        AND t.transfer_id IS NULL AND t.one_sided IS DISTINCT FROM 'marked'
        AND (t.occurred_on BETWEEN $3::date AND $4::date
             OR (t.split_mode = 'months' AND EXISTS (SELECT 1 FROM transaction_parts p
                   WHERE p.household_id = t.household_id AND p.transaction_id = t.id
                     AND p.month BETWEEN $3::date AND $4::date)))
      ORDER BY t.occurred_on, t.id`,
    [householdId, [...accountIds], from, to],
  );
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    amount: Money.of(r.amount, r.currency),
    date: r.date,
    parts:
      r.split_mode === null || !r.parts
        ? null
        : r.parts.map((p) => ({
            categoryId: p.categoryId,
            month: p.month,
            amount: Money.of(p.amount, r.currency),
          })),
    oneOff: r.one_off,
  }));
}

/**
 * FIN-03@PoC FR 8 (owner, 2026-11-26, decision 11): the marked transfers dated (by the earlier side, edge case 1) from
 * `from` to `to`, with both sides and the kept rate — for the budget's «Комісії банку» of a fee or a currency
 * difference. Bounded by the space and the dates: driven by the side whose date is the transfer's
 * (`transactions_by_date`), each other row joined by its key; one row per transfer.
 */
export async function transfersDatedIn(
  q: ModuleQueryRunner,
  householdId: string,
  from: string,
  to: string,
): Promise<
  {
    readonly id: string;
    readonly date: string;
    readonly outflow: { readonly accountId: string; readonly amount: Money };
    readonly inflow: { readonly accountId: string; readonly amount: Money };
    readonly rate: ExchangeRate | null;
    /** IMP-03 FR 21: the category chosen for the fee; null — «Комісії банку». */
    readonly feeCategoryId: string | null;
  }[]
> {
  const { rows } = await q.query<{
    id: string;
    date: string;
    out_account: string;
    out_amount: string;
    out_currency: string;
    in_account: string;
    in_amount: string;
    in_currency: string;
    rate: string | null;
    rate_date: string | null;
    rate_source: string | null;
    fee_category_id: string | null;
  }>(
    `SELECT DISTINCT ON (f.id) f.id, to_char(t.occurred_on, 'YYYY-MM-DD') AS date, f.fee_category_id,
            o.account_id AS out_account, o.amount::text AS out_amount, o.currency AS out_currency,
            i.account_id AS in_account, i.amount::text AS in_amount, i.currency AS in_currency,
            f.rate::text AS rate, f.rate_date::text AS rate_date, f.rate_source
       FROM transactions t
       JOIN transfers f ON f.household_id = t.household_id AND f.id = t.transfer_id
       JOIN transactions o ON o.household_id = f.household_id AND o.id = f.outflow_id
       JOIN transactions i ON i.household_id = f.household_id AND i.id = f.inflow_id
      WHERE t.household_id = $1 AND t.transfer_id IS NOT NULL AND t.occurred_on BETWEEN $2::date AND $3::date
        AND t.occurred_on = LEAST(o.occurred_on, i.occurred_on)
      ORDER BY f.id`,
    [householdId, from, to],
  );
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    feeCategoryId: r.fee_category_id,
    outflow: { accountId: r.out_account, amount: Money.of(r.out_amount, r.out_currency) },
    inflow: { accountId: r.in_account, amount: Money.of(r.in_amount, r.in_currency) },
    rate:
      r.rate === null
        ? null
        : exchangeRate({
            base: r.in_currency,
            quote: r.out_currency,
            rate: r.rate,
            date: r.rate_date!,
            source: r.rate_source!,
          }),
  }));
}

/**
 * BUD-06@PoC FR 4, FR 5: the date of the first transaction the budget counts on these accounts (as `budgetRows`: shown,
 * no merged duplicate, no side of a transfer) — where the space's history starts; null — none.
 */
export async function budgetFirstDate(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
): Promise<string | null> {
  if (accountIds.length === 0) return null;
  const { rows } = await q.query<{ first: string | null }>(
    `SELECT to_char(min(t.occurred_on), 'YYYY-MM-DD') AS first
       FROM transactions t
      WHERE t.household_id = $1 AND t.account_id = ANY($2::uuid[]) AND NOT t.hidden AND t.merged_into IS NULL
        AND t.transfer_id IS NULL AND t.one_sided IS DISTINCT FROM 'marked'`,
    [householdId, [...accountIds]],
  );
  return rows[0]?.first ?? null;
}

/** BUD-02@PoC FR 2: the date of the last such transaction up to `until` — where the wizard starts looking back. */
export async function budgetLastDate(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  until: string,
): Promise<string | null> {
  if (accountIds.length === 0) return null;
  const { rows } = await q.query<{ last: string | null }>(
    `SELECT to_char(max(t.occurred_on), 'YYYY-MM-DD') AS last
       FROM transactions t
      WHERE t.household_id = $1 AND t.account_id = ANY($2::uuid[]) AND NOT t.hidden AND t.merged_into IS NULL
        AND t.transfer_id IS NULL AND t.one_sided IS DISTINCT FROM 'marked' AND t.occurred_on <= $3::date`,
    [householdId, [...accountIds], until],
  );
  return rows[0]?.last ?? null;
}

/**
 * BUD-03@PoC FR 5 «Платіж місяця вважається сплаченим, коли в місяці є перший платіж на цей рахунок»: which of these
 * accounts got money in the dates — a shown transaction with a positive amount, a side of a transfer too (a loan is
 * mostly paid by a transfer from an own account); merged duplicates are not counted.
 */
export async function accountsPaidIn(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  from: string,
  to: string,
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const { rows } = await q.query<{ account_id: string }>(
    `SELECT DISTINCT account_id FROM transactions
      WHERE household_id = $1 AND account_id = ANY($2::uuid[]) AND NOT hidden AND merged_into IS NULL
        AND amount > 0 AND occurred_on BETWEEN $3::date AND $4::date`,
    [householdId, [...accountIds], from, to],
  );
  return new Set(rows.map((r) => r.account_id));
}

/** BUD-03@PoC FR 5: what `accountsPaidIn` counts, summed by account and currency in the database (NUMERIC). */
export async function accountPaymentTotals(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, Money[]>> {
  const totals = new Map<string, Money[]>();
  if (accountIds.length === 0) return totals;
  const { rows } = await q.query<{ account_id: string; total: string; currency: string }>(
    `SELECT account_id, currency, SUM(amount)::text AS total FROM transactions
      WHERE household_id = $1 AND account_id = ANY($2::uuid[]) AND NOT hidden AND merged_into IS NULL
        AND amount > 0 AND occurred_on BETWEEN $3::date AND $4::date
      GROUP BY account_id, currency`,
    [householdId, [...accountIds], from, to],
  );
  for (const r of rows)
    totals.set(r.account_id, [...(totals.get(r.account_id) ?? []), Money.of(r.total, r.currency)]);
  return totals;
}

/**
 * BUD-07@PoC FR 16 as module recurring reads it: the payments to these accounts (a loan's) in the dates (YYYY-MM-DD, both
 * included) — shown transactions with a positive amount, a side of a transfer too, as `accountsPaidIn` counts them —
 * oldest first; at most the newest `PAYMENTS_TO_ACCOUNTS_MAX` (a bound on the read: the caller reads 430 days at most).
 */
export const PAYMENTS_TO_ACCOUNTS_MAX = 5000;

export async function paymentsToAccounts(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly string[],
  from: string,
  to: string,
): Promise<{ accountId: string; transactionId: string; date: string }[]> {
  if (accountIds.length === 0) return [];
  const { rows } = await q.query<{ id: string; account_id: string; occurred_on: string }>(
    `SELECT id, account_id, occurred_on::text AS occurred_on FROM transactions
      WHERE household_id = $1 AND account_id = ANY($2::uuid[]) AND NOT hidden AND merged_into IS NULL
        AND amount > 0 AND occurred_on BETWEEN $3::date AND $4::date
      ORDER BY occurred_on DESC, id LIMIT ${PAYMENTS_TO_ACCOUNTS_MAX}`,
    [householdId, [...accountIds], from, to],
  );
  return rows.map((r) => ({ accountId: r.account_id, transactionId: r.id, date: r.occurred_on })).reverse();
}

/**
 * What module categorization asks of the space's transactions before it changes one's category (BUD-01@PoC FR 5, FR 6;
 * FIN-03 FR 7, FR 11): whether each of `ids` exists (hidden too), is a side of a transfer, is split or is a merged
 * duplicate. Missing ids are absent from the map. With `hold`, the found rows stay locked FOR SHARE until the
 * caller's transaction ends (decision 9 of #674): the rollback of their import batch (rows FOR UPDATE, in id order)
 * waits for the caller, and the caller waits for a rollback that holds them, then reads them as missing.
 */
export async function categorizableFacts(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
  hold = false,
): Promise<ReadonlyMap<string, { transfer: boolean; split: boolean; merged: boolean }>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<{ id: string; transfer: boolean; split: boolean; merged: boolean }>(
    `SELECT id, is_transfer AS transfer, is_split AS split, merged_into IS NOT NULL AS merged
       FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[]) AND rolled_back_at IS NULL` +
      (hold ? ` ORDER BY id FOR SHARE` : ``),
    [householdId, ids],
  );
  return new Map(rows.map((r) => [r.id, { transfer: r.transfer, split: r.split, merged: r.merged }]));
}

/**
 * What module merchants reads of the space's transactions (BUD-14@PoC FR 1, FR 2): the counterparty — the bank's
 * description as received, or as the user typed it — of each existing transaction of `ids` (hidden ones too). Missing
 * ids are absent; a transaction without a counterparty maps to null.
 */
export async function counterpartiesOf(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<{ id: string; counterparty: string | null }>(
    `SELECT id, counterparty FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  return new Map(rows.map((r) => [r.id, r.counterparty]));
}

/**
 * BUD-14@PoC FR 3 («Об'єднати з…»): every distinct counterparty of the space's shown transactions with how many have
 * it. Read only.
 */
export async function counterpartyCounts(
  q: ModuleQueryRunner,
  householdId: string,
): Promise<{ readonly counterparty: string; readonly count: number }[]> {
  const { rows } = await q.query<{ counterparty: string; count: string }>(
    `SELECT counterparty, count(*) AS count FROM transactions
      WHERE household_id = $1 AND counterparty IS NOT NULL AND NOT hidden
      GROUP BY counterparty ORDER BY counterparty`,
    [householdId],
  );
  return rows.map((r) => ({ counterparty: r.counterparty, count: Number(r.count) }));
}

/**
 * What module recurring reads of the space's transactions (BUD-07@PoC FR 1): the shown transactions with a counterparty
 * dated `from`…`to` (both included) that are no side of a transfer and were merged into none — either status, entered
 * by hand or imported — newest first, at most `limit`. Read only.
 */
export async function recurringHistory(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly from: string; readonly to: string; readonly limit: number },
): Promise<
  {
    readonly id: string;
    readonly accountId: string;
    readonly date: string;
    readonly amount: string;
    readonly currency: string;
    readonly counterparty: string;
  }[]
> {
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    occurred_on: string;
    amount: string;
    currency: string;
    counterparty: string;
  }>(
    `SELECT id, account_id, to_char(occurred_on, 'YYYY-MM-DD') AS occurred_on, amount::text AS amount, currency,
            counterparty
       FROM transactions
      WHERE household_id = $1 AND occurred_on BETWEEN $2::date AND $3::date
        AND counterparty IS NOT NULL AND NOT hidden AND transfer_id IS NULL AND merged_into IS NULL
      ORDER BY occurred_on DESC, id DESC
      LIMIT $4`,
    [householdId, query.from, query.to, query.limit],
  );
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    date: r.occurred_on,
    amount: r.amount,
    currency: r.currency,
    counterparty: r.counterparty,
  }));
}

/**
 * BUD-07@PoC EC6 (module recurring): the breaks of each account's transactions up to `to` — a day with `gapDays` or more
 * to the account's next one, and its latest day — latest first, at most `limit`. Every transaction counts, with a
 * counterparty or not, hidden or a side of a transfer; one merged into another does not. `dense` — a transaction less
 * than `gapDays` before that day. Read only.
 */
export async function recurringBreaks(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly to: string; readonly gapDays: number; readonly limit: number },
): Promise<
  {
    readonly accountId: string;
    readonly after: string;
    readonly until: string | null;
    readonly dense: boolean;
  }[]
> {
  const { rows } = await q.query<{
    account_id: string;
    after: string;
    until: string | null;
    dense: boolean;
  }>(
    `WITH days AS (
       SELECT DISTINCT account_id, occurred_on AS day FROM transactions
        WHERE household_id = $1 AND occurred_on <= $2::date AND merged_into IS NULL),
     around AS (
       SELECT account_id, day, lag(day) OVER w AS before, lead(day) OVER w AS next FROM days
       WINDOW w AS (PARTITION BY account_id ORDER BY day))
     SELECT account_id, to_char(day, 'YYYY-MM-DD') AS after, to_char(next, 'YYYY-MM-DD') AS until,
            coalesce(day - before < $3::int, false) AS dense
       FROM around
      WHERE next IS NULL OR next - day >= $3::int
      ORDER BY day DESC, account_id
      LIMIT $4`,
    [householdId, query.to, query.gapDays, query.limit],
  );
  return rows.map((r) => ({ accountId: r.account_id, after: r.after, until: r.until, dense: r.dense }));
}

/** As `recurringHistory`, each account within its own days (BUD-07@PoC FR 1, EC6). Read only. */
export async function recurringWindowHistory(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly windows: readonly { readonly accountId: string; readonly from: string; readonly to: string }[];
    readonly limit: number;
  },
): ReturnType<typeof recurringHistory> {
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    occurred_on: string;
    amount: string;
    currency: string;
    counterparty: string;
  }>(
    `SELECT t.id, t.account_id, to_char(t.occurred_on, 'YYYY-MM-DD') AS occurred_on, t.amount::text AS amount,
            t.currency, t.counterparty
       FROM transactions t
       JOIN unnest($2::uuid[], $3::date[], $4::date[]) AS w(account_id, first_day, last_day)
         ON t.account_id = w.account_id AND t.occurred_on BETWEEN w.first_day AND w.last_day
      WHERE t.household_id = $1 AND t.counterparty IS NOT NULL AND NOT t.hidden AND t.transfer_id IS NULL
        AND t.merged_into IS NULL
      ORDER BY t.occurred_on DESC, t.id DESC
      LIMIT $5`,
    [
      householdId,
      query.windows.map((w) => w.accountId),
      query.windows.map((w) => w.from),
      query.windows.map((w) => w.to),
      query.limit,
    ],
  );
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    date: r.occurred_on,
    amount: r.amount,
    currency: r.currency,
    counterparty: r.counterparty,
  }));
}

/** Whether `recurringHistory` would have anything to read if every transaction had a counterparty. Read only. */
export async function recurringHasTransactions(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly from: string; readonly to: string },
): Promise<boolean> {
  const { rows } = await q.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM transactions
        WHERE household_id = $1 AND occurred_on BETWEEN $2::date AND $3::date
          AND NOT hidden AND transfer_id IS NULL AND merged_into IS NULL) AS found`,
    [householdId, query.from, query.to],
  );
  return rows[0]?.found === true;
}

/**
 * BUD-07@PoC FR 8 (module recurring, wave 2 row 26): the space's shown transactions in a period — no side of a transfer,
 * merged into none — with or without a counterparty (a charge is matched by its category too), newest first, at most
 * `limit`.
 */
export async function recurringMatching(
  q: ModuleQueryRunner,
  householdId: string,
  query: { readonly from: string; readonly to: string; readonly limit: number },
): Promise<
  {
    readonly id: string;
    readonly accountId: string;
    readonly date: string;
    readonly amount: string;
    readonly currency: string;
    readonly counterparty: string | null;
  }[]
> {
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    occurred_on: string;
    amount: string;
    currency: string;
    counterparty: string | null;
  }>(
    `SELECT id, account_id, to_char(occurred_on, 'YYYY-MM-DD') AS occurred_on, amount::text AS amount, currency,
            counterparty
       FROM transactions
      WHERE household_id = $1 AND occurred_on BETWEEN $2::date AND $3::date
        AND NOT hidden AND transfer_id IS NULL AND merged_into IS NULL
      ORDER BY occurred_on DESC, id DESC
      LIMIT $4`,
    [householdId, query.from, query.to, query.limit],
  );
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    date: r.occurred_on,
    amount: r.amount,
    currency: r.currency,
    counterparty: r.counterparty,
  }));
}

/**
 * IMP-02@PoC FR 15: of `ids`, the subaccounts a transaction of the space is on — any status, hidden or not, posted to
 * the journal or not yet. Read only.
 */
export async function subaccountsInUse(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await q.query<{ id: string }>(
    `SELECT DISTINCT subaccount_id AS id FROM transactions WHERE household_id = $1 AND subaccount_id = ANY($2::uuid[])`,
    [householdId, ids],
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * IMP-16@main-flows FR 3: of the subaccounts `ids`, those with a transaction that is not rolled back (a rolled-back one
 * has its journal entries reversed, so it does not keep a wallet).
 */
export async function subaccountsInLiveUse(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await q.query<{ id: string }>(
    `SELECT DISTINCT subaccount_id AS id FROM transactions
      WHERE household_id = $1 AND subaccount_id = ANY($2::uuid[]) AND rolled_back_at IS NULL`,
    [householdId, ids],
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * IMP-16@main-flows FR 3 (the rollback dialog): of the wallets `wallets` (account, currency), those holding a transaction
 * that is not rolled back other than `ignoring` (the ones the rollback takes), as `account_id/CURRENCY` keys, the
 * account's id lower-case. Read only.
 */
export async function walletsInLiveUse(
  q: ModuleQueryRunner,
  householdId: string,
  wallets: readonly { readonly accountId: string; readonly currency: string }[],
  ignoring: readonly string[],
): Promise<ReadonlySet<string>> {
  if (wallets.length === 0) return new Set();
  const { rows } = await q.query<{ account_id: string; currency: string }>(
    `SELECT DISTINCT t.account_id, t.currency FROM transactions t
       JOIN unnest($2::uuid[], $3::text[]) AS w(account_id, currency)
         ON w.account_id = t.account_id AND w.currency = t.currency
      WHERE t.household_id = $1 AND t.rolled_back_at IS NULL AND NOT (t.id = ANY($4::uuid[]))`,
    [householdId, wallets.map((w) => w.accountId), wallets.map((w) => w.currency), ignoring],
  );
  return new Set(rows.map((r) => `${r.account_id.toLowerCase()}/${r.currency}`));
}

/**
 * BUD-13@PoC FR 9 («Вибрано N · Сума ±X €»): the amounts of the selected transactions `ids` of the space by currency
 * and date, for the total at the official rate of each transaction's date (`ListTotals`). Ids of another space or of
 * none are simply not there.
 */
export async function selectionGroups(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<AmountGroup[]> {
  const { rows } = await q.query<{ currency: string; date: string; sum: string; count: number }>(
    `SELECT currency, occurred_on::text AS date, sum(amount)::text AS sum, count(*)::int AS count
       FROM transactions WHERE household_id = $1 AND id = ANY($2::uuid[])
      GROUP BY currency, occurred_on ORDER BY occurred_on, currency`,
    [householdId, [...ids]],
  );
  return rows.map((r) => ({
    currency: r.currency,
    date: r.date,
    sum: Money.of(r.sum, r.currency),
    count: r.count,
  }));
}

/**
 * BUD-12@PoC FR 15 (owner decision 2026-12-07, notes № 24): the money of the queue still to review — every queued
 * (shown) transaction by its absolute value, expenses and income added without a sign — by currency and date, for the total
 * at the official rate of each transaction's date (`ListTotals`), as the totals row of the list takes them. The set is
 * the counter's (`reviewQueueCount`); reviewed transactions are not in it.
 */
export async function reviewQueueGroups(q: ModuleQueryRunner, householdId: string): Promise<AmountGroup[]> {
  const { rows } = await q.query<{ currency: string; date: string; sum: string; count: number }>(
    `SELECT currency, occurred_on::text AS date, sum(abs(amount))::text AS sum, count(*)::int AS count
       FROM transactions WHERE household_id = $1 AND review = 'queued' AND NOT hidden
      GROUP BY currency, occurred_on ORDER BY occurred_on, currency`,
    [householdId],
  );
  return rows.map((r) => ({
    currency: r.currency,
    date: r.date,
    sum: Money.of(r.sum, r.currency),
    count: r.count,
  }));
}

/**
 * BUD-12 FR 2, AC9: how many transactions are in the space's «До розбору» — the counter of «Транзакції» in the side menu
 * and of the tab; shown ones only (a hidden or merged duplicate leaves the queue).
 */
export async function reviewQueueCount(q: ModuleQueryRunner, householdId: string): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM transactions WHERE household_id = $1 AND review = 'queued' AND NOT hidden`,
    [householdId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * FIN-12@PoC FR 12 (accounts' merge warning): how many live transfers have both sides on the two accounts — they stop
 * being transfers when the accounts are merged (owner decision 2026-11-28, 2 а).
 */
export async function transfersBetween(
  q: ModuleQueryRunner,
  householdId: string,
  accountIds: readonly [string, string],
): Promise<number> {
  const { rows } = await q.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM transfers f
       JOIN transactions o ON o.household_id = f.household_id AND o.id = f.outflow_id
       JOIN transactions i ON i.household_id = f.household_id AND i.id = f.inflow_id
      WHERE f.household_id = $1 AND o.account_id = ANY($2::uuid[]) AND i.account_id = ANY($2::uuid[])
        AND o.rolled_back_at IS NULL AND i.rolled_back_at IS NULL`,
    [householdId, [...accountIds]],
  );
  return Number(rows[0]?.n ?? "0");
}

/**
 * BUD-11@PoC FR 3 «Схожа витрата вже є»: the space's shown transactions of the date with the same signed amount in the
 * same currency — not a merged duplicate, not a side of a transfer, not split (a split one has no single category), not
 * rolled back — at most `limit` ids (index `transactions_by_date`). The caller compares their categories (module
 * categorization). Read only.
 */
export async function sameDayAndAmount(
  q: ModuleQueryRunner,
  householdId: string,
  date: string,
  amount: Money,
  limit: number,
): Promise<string[]> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT id FROM transactions
      WHERE household_id = $1 AND occurred_on = $2::date AND currency = $3 AND amount = $4::numeric
        AND NOT hidden AND merged_into IS NULL AND transfer_id IS NULL AND split_mode IS NULL
        AND rolled_back_at IS NULL
      ORDER BY id LIMIT $5::int`,
    [householdId, date, amount.currency, amount.amount.toFixed(), limit],
  );
  return rows.map((r) => r.id);
}
