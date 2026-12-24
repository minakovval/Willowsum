import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { pairKey } from "../../application/index.ts";

/** `pair_dismissals` (migrations/0003_pair_dismissals.sql): «Не пара» of a refund pair or a hold pair, per space. */
export type DismissalKind = "refund" | "hold";

export async function dismissedKeys(
  q: HouseholdQueryRunner,
  householdId: string,
  kind: DismissalKind,
): Promise<ReadonlySet<string>> {
  const { rows } = await q.query<{ first_id: string; second_id: string }>(
    `SELECT first_id::text, second_id::text FROM pair_dismissals WHERE household_id = $1 AND kind = $2`,
    [householdId, kind],
  );
  return new Set(rows.map((r) => pairKey(r.first_id, r.second_id)));
}

/** Whether this one pair is dismissed. */
export async function isDismissed(
  q: HouseholdQueryRunner,
  householdId: string,
  kind: DismissalKind,
  firstId: string,
  secondId: string,
): Promise<boolean> {
  const { rowCount } = await q.query(
    `SELECT 1 FROM pair_dismissals WHERE household_id = $1 AND kind = $2 AND first_id = $3 AND second_id = $4`,
    [householdId, kind, firstId, secondId],
  );
  return rowCount === 1;
}

/** A new dismissal; false when the pair was dismissed already. */
export async function insertDismissal(
  q: HouseholdQueryRunner,
  householdId: string,
  kind: DismissalKind,
  firstId: string,
  secondId: string,
): Promise<boolean> {
  const { rowCount } = await q.query(
    `INSERT INTO pair_dismissals (household_id, kind, first_id, second_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [householdId, kind, firstId, secondId],
  );
  return rowCount === 1;
}

/** «Відмінити» of a bulk «Не пара» (IMP-03 FR 33): the pair may be proposed again. */
export async function deleteDismissal(
  q: HouseholdQueryRunner,
  householdId: string,
  kind: DismissalKind,
  firstId: string,
  secondId: string,
): Promise<void> {
  await q.query(
    `DELETE FROM pair_dismissals WHERE household_id = $1 AND kind = $2 AND first_id = $3 AND second_id = $4`,
    [householdId, kind, firstId, secondId],
  );
}
