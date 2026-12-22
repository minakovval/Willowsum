import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { backfillMerchants } from "./merchant.ts";

/**
 * BUD-12@PoC FR 14 (row D4, part 2): «Запам'ятати: <мерчант> → <категорія>» confirms every transaction of the merchant's
 * group that is still in the queue, and its «Скасувати» puts the same ones back — each in one transaction of this
 * module, the rows locked in the order of their ids. A confirmation here is the one of `application/review.ts`
 * (`review` becomes `confirmed`, version + 1); the group's audit entry is the caller's (module categorization).
 *
 * `confirmGroup` locks `review = 'queued'` rows only: a row that another request confirmed meanwhile is no longer
 * queued once the lock is got (READ COMMITTED re-checks the row), so two requests for one group confirm each row once.
 * A merged duplicate is never confirmed (FIN-03 FR 11), a hidden one is not in the queue's set. A row with a bank conflict
 * (FIN-03@accounts FR 44) stays queued: the group's button does not show it.
 */
export interface ConfirmedRow {
  readonly id: string;
  /** The row's version after the change (what `reopen` expects). */
  readonly version: number;
}

export async function confirmGroup(
  q: ModuleQueryRunner,
  householdId: string,
  merchantKeys: readonly string[],
): Promise<readonly ConfirmedRow[]> {
  if (merchantKeys.length === 0) return [];
  await backfillMerchants(q, householdId);
  const { rows } = await q.query<{ id: string }>(
    `SELECT id FROM transactions
      WHERE household_id = $1 AND review = 'queued' AND NOT hidden AND merged_into IS NULL
        AND merchant_key = ANY($2::text[]) AND edited_amount IS NULL AND edited_date IS NULL
      ORDER BY id
      FOR UPDATE`,
    [householdId, merchantKeys],
  );
  if (rows.length === 0) return [];
  const updated = await q.query<{ id: string; version: number }>(
    `UPDATE transactions SET review = 'confirmed', version = version + 1, updated_at = now()
      WHERE household_id = $1 AND id = ANY($2::uuid[]) AND review = 'queued'
      RETURNING id, version`,
    [householdId, rows.map((r) => r.id)],
  );
  return updated.rows.map((r) => ({ id: r.id, version: r.version })).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * «Скасувати»: of `items` the rows still `confirmed` at the version the confirmation left go back to the queue (version
 * + 1); any other — changed since, or gone — is `notRestored`.
 */
export async function reopenConfirmed(
  q: ModuleQueryRunner,
  householdId: string,
  items: readonly ConfirmedRow[],
): Promise<{ readonly restored: readonly ConfirmedRow[]; readonly notRestored: readonly string[] }> {
  if (items.length === 0) return { restored: [], notRestored: [] };
  const { rows } = await q.query<{ id: string; version: number; review: string | null; merged: boolean }>(
    `SELECT id, version, review, merged_into IS NOT NULL AS merged FROM transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[])
      ORDER BY id
      FOR UPDATE`,
    [householdId, items.map((i) => i.id)],
  );
  const current = new Map(rows.map((r) => [r.id, r]));
  const restorable: string[] = [];
  const notRestored: string[] = [];
  for (const item of items) {
    const row = current.get(item.id);
    if (row && row.review === "confirmed" && !row.merged && row.version === item.version)
      restorable.push(item.id);
    else notRestored.push(item.id);
  }
  const restored: ConfirmedRow[] = [];
  if (restorable.length > 0) {
    const updated = await q.query<{ id: string; version: number }>(
      `UPDATE transactions SET review = 'queued', version = version + 1, updated_at = now()
        WHERE household_id = $1 AND id = ANY($2::uuid[])
        RETURNING id, version`,
      [householdId, restorable],
    );
    restored.push(...updated.rows.map((r) => ({ id: r.id, version: r.version })));
  }
  return { restored, notRestored };
}
