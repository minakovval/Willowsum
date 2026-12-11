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

/** At most this many distinct texts are filled in one pass (a space's history repeats its texts a great deal). */
const BACKFILL_PART = 500;
/** At most this many passes in one call; a space with more distinct texts finishes on its next read. */
const BACKFILL_PASSES = 40;

/**
 * FR 14 backfill: the transactions of the space with no stored merchant yet — every row written before 0023, a row of
 * the previous code, a row whose counterparty was changed since — get theirs from their texts, by `merchantOf`: one read
 * of the distinct (counterparty, original description) pairs and one update per part. Idempotent (only rows still
 * without a source are written); a concurrent run writes the same values. Returns whether none is left.
 */
export async function backfillMerchants(q: ModuleQueryRunner, householdId: string): Promise<boolean> {
  for (let pass = 0; pass < BACKFILL_PASSES; pass++) {
    const { rows } = await q.query<{ counterparty: string | null; bank_description: string | null }>(
      `SELECT counterparty, bank_description FROM transactions
        WHERE household_id = $1 AND merchant_source IS NULL
        GROUP BY counterparty, bank_description LIMIT $2`,
      [householdId, BACKFILL_PART],
    );
    if (rows.length === 0) return true;
    const found = rows.map((r) => merchantOf(r.counterparty, r.bank_description));
    await q.query(
      `UPDATE transactions t SET merchant_key = v.key, merchant_source = v.source
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS v(counterparty, bank_description, key, source)
        WHERE t.household_id = $1 AND t.merchant_source IS NULL
          AND t.counterparty IS NOT DISTINCT FROM v.counterparty
          AND t.bank_description IS NOT DISTINCT FROM v.bank_description`,
      [
        householdId,
        rows.map((r) => r.counterparty),
        rows.map((r) => r.bank_description),
        found.map((m) => m.key),
        found.map((m) => m.source),
      ],
    );
  }
  return false;
}
