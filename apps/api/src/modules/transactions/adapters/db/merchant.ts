import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { normalizeDescription } from "../../../merchants/index.ts";

/**
 * BUD-12@PoC FR 14 (row D4; owner decision 2026-12-07, notes № 23, 26): the merchant of a transaction, determined once
 * from the text the bank gave it and stored on the transaction (`merchant_key`, `merchant_source`;
 * 0023_merchant.sql). The function is module merchants' `normalizeDescription` — the one that names the merchants of the
 * space (BUD-14 FR 1) and that the web's «Мерчант з опису банку» hint asks through `GET /v1/category-suggestions` — so a
 * rename or a merge of the merchant (the merchant's own row, never the transactions') changes what is shown, not what is
 * stored.
 */
export type MerchantSource = "counterparty" | "bank_description" | "none";

export interface StoredMerchant {
  /** The merchant's match key; null only for `none`. */
  readonly key: string | null;
  readonly source: MerchantSource;
}

/**
 * The text a merchant is taken from: the counterparty (the bank's description, the text of a file without a counterparty
 * column — BUD-14 FR 19 — or as typed), else the original description of the bank. A counterparty that has no merchant
 * once cleaned (nothing but numbers and masks) gives way to the original description; none of them — `none`.
 */
export function merchantOf(counterparty: string | null, bankDescription: string | null): StoredMerchant {
  for (const [text, source] of [
    [counterparty, "counterparty"],
    [bankDescription, "bank_description"],
  ] as const) {
    const merchant = normalizeDescription(text);
    if (merchant !== null) return { key: merchant.key, source };
  }
  return { key: null, source: "none" };
}

/** At most this many rows are filled in one pass, by id (a keyset: each pass reads the next ids, never the whole set). */
const BACKFILL_PART = 2_000;
/** At most this many passes in one call; a space with more rows to fill finishes on its next read. */
const BACKFILL_PASSES = 50;

/**
 * FR 14 backfill: the transactions of the space with no stored merchant yet — every row written before 0023, a row of
 * the previous code, a row whose counterparty was changed since — get theirs from their texts, by `merchantOf`: rows by
 * id (the order every concurrent run locks them in, so two runs never deadlock), one update per part joined on the
 * primary key (an equality the planner hashes or looks up; `IS NOT DISTINCT FROM` on the texts would be a nested loop
 * of every pending row by every text of the part). The texts read are re-checked in the UPDATE, so a row whose
 * counterparty changed meanwhile keeps no stale merchant. Idempotent (only rows still without a source are written).
 * Returns whether none is left.
 */
interface PendingRow {
  readonly id: string;
  readonly counterparty: string | null;
  readonly bank_description: string | null;
}

export async function backfillMerchants(q: ModuleQueryRunner, householdId: string): Promise<boolean> {
  let after: string | null = null;
  const memo = new Map<string, StoredMerchant>();
  for (let pass = 0; pass < BACKFILL_PASSES; pass++) {
    const { rows }: { readonly rows: readonly PendingRow[] } = await q.query<PendingRow>(
      `SELECT id, counterparty, bank_description FROM transactions
        WHERE household_id = $1 AND merchant_source IS NULL AND ($2::uuid IS NULL OR id > $2::uuid)
        ORDER BY id LIMIT $3`,
      [householdId, after, BACKFILL_PART],
    );
    if (rows.length === 0) return true;
    const found = rows.map((r) => {
      const memoKey = JSON.stringify([r.counterparty, r.bank_description]);
      let m = memo.get(memoKey);
      if (!m) memo.set(memoKey, (m = merchantOf(r.counterparty, r.bank_description)));
      return m;
    });
    await q.query(
      `UPDATE transactions t SET merchant_key = v.key, merchant_source = v.source
         FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[])
              AS v(id, counterparty, bank_description, key, source)
        WHERE t.household_id = $1 AND t.id = v.id AND t.merchant_source IS NULL
          AND t.counterparty IS NOT DISTINCT FROM v.counterparty
          AND t.bank_description IS NOT DISTINCT FROM v.bank_description`,
      [
        householdId,
        rows.map((r) => r.id),
        rows.map((r) => r.counterparty),
        rows.map((r) => r.bank_description),
        found.map((m) => m.key),
        found.map((m) => m.source),
      ],
    );
    after = rows[rows.length - 1]!.id;
  }
  return false;
}
