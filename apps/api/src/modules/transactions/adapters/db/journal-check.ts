import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * ARC-11@accounts FR 23: the source ids of the space's rows that the journal must hold an entry for, as the hand-off
 * makes it (application/hand-off.ts `desiredJournal`): a row neither rolled back, «Очікує», merged into another nor a
 * hidden manual one; of a transfer only the outflow, under the transfer's id. Only rows last changed before `before`,
 * one page at a time by the row id. Ids only.
 */
export async function journaledRows(
  q: HouseholdQueryRunner,
  before: Date,
  after: string | null,
  limit: number,
): Promise<{ sourceIds: string[]; next: string | null }> {
  const { rows } = await q.query<{ id: string; source_id: string }>(
    `SELECT t.id, coalesce(t.transfer_id, t.id) AS source_id
       FROM transactions t
       LEFT JOIN transfers f ON f.household_id = t.household_id AND f.id = t.transfer_id
      WHERE t.household_id = $1 AND ($2::uuid IS NULL OR t.id > $2::uuid) AND t.updated_at < $3
        AND t.rolled_back_at IS NULL AND t.status <> 'pending' AND t.merged_into IS NULL
        AND NOT (t.hidden AND t.source = 'manual')
        AND (t.transfer_id IS NULL OR f.outflow_id = t.id)
      ORDER BY t.id LIMIT $4`,
    [q.householdId, after, before, limit],
  );
  return {
    sourceIds: rows.map((r) => r.source_id),
    next: rows.length === limit ? rows[rows.length - 1]!.id : null,
  };
}
