import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * IMP-04@main-flows FR 3 («Зіставлення рахунків … з минулого імпорту цієї таблиці діють знову»): which account of the
 * space holds a transaction with each of these table-row fingerprints (`sheet_fingerprint`, 0024). Only the space's own
 * rows (`household_id` and its policy), never one rolled back with its batch; at most {@link SHEET_ACCOUNTS_MAX}
 * fingerprints a call (more are not looked up). Read only; no amount, date or text leaves.
 */
export const SHEET_ACCOUNTS_MAX = 5000;

export const SHEET_ACCOUNTS_SQL = `SELECT DISTINCT sheet_fingerprint, account_id
     FROM transactions
    WHERE household_id = $1 AND sheet_fingerprint = ANY($2::text[]) AND rolled_back_at IS NULL`;

export async function sheetAccounts(
  q: ModuleQueryRunner,
  householdId: string,
  fingerprints: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const asked = [...new Set(fingerprints)].slice(0, SHEET_ACCOUNTS_MAX);
  if (asked.length === 0) return new Map();
  const { rows } = await q.query<{ sheet_fingerprint: string; account_id: string }>(SHEET_ACCOUNTS_SQL, [
    householdId,
    asked,
  ]);
  return new Map(rows.map((r) => [r.sheet_fingerprint, r.account_id]));
}
