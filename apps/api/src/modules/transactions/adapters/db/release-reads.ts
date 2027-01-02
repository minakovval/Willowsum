import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { CandidateRow, LockedReleaseReads, ReleaseReads } from "../../application/release.ts";
import { HAND_OFF_JOB } from "../queue/job.ts";
import { possibleDuplicateIds } from "./store.ts";

type Row = { id: string; amount: string; currency: string; date: string };

const withId = (r: Row): CandidateRow => ({ id: r.id, amount: Money.of(r.amount, r.currency), date: r.date });

/** BUD-12 (owner, 2027-01-01): what the release of rows from «До розбору» reads of the space's transactions. */
export function releaseReads(q: ModuleQueryRunner): ReleaseReads {
  return {
    async candidates(householdId, ids): Promise<readonly CandidateRow[]> {
      const { rows } = await q.query<Row>(
        `SELECT id, amount::text AS amount, currency, occurred_on::text AS date FROM transactions
          WHERE household_id = $1 AND id = ANY($2::uuid[]) AND review = 'queued' AND amount < 0
            AND rolled_back_at IS NULL`,
        [householdId, ids],
      );
      return rows.map(withId);
    },
    async expenses(householdId, from, to) {
      const { rows } = await q.query<Row>(
        `SELECT id, amount::text AS amount, currency, occurred_on::text AS date FROM transactions
          WHERE household_id = $1 AND occurred_on BETWEEN $2::date AND $3::date AND amount < 0
            AND NOT hidden AND merged_into IS NULL AND rolled_back_at IS NULL AND transfer_id IS NULL
            AND (one_sided IS NULL OR one_sided = 'dismissed') AND bank_status IS DISTINCT FROM 'failed'`,
        [householdId, from, to],
      );
      return rows.map(withId);
    },
  };
}

export function lockedReleaseReads(q: ModuleQueryRunner, duplicateWindowDays: number): LockedReleaseReads {
  return {
    async held(householdId, ids) {
      if (ids.length === 0) return new Set();
      const held = new Set(await possibleDuplicateIds(q, householdId, ids, duplicateWindowDays));
      // A person's change since the import: its hand-off names who made it (the import's own is «create»).
      const { rows } = await q.query<{ id: string }>(
        `SELECT DISTINCT payload->>'transactionId' AS id FROM jobs
          WHERE household_id = $1 AND name = $2 AND payload->>'transactionId' = ANY($3::text[])
            AND payload->>'actorAccountId' IS NOT NULL AND payload->>'action' <> 'create'`,
        [householdId, HAND_OFF_JOB.name, ids],
      );
      for (const r of rows) held.add(r.id);
      // A row that took the place of one the person had confirmed or changed by hand (a «замінено» pending one,
      // NFR-05@import FR 7): its return into «До розбору» is for them.
      const replaced = await q.query<{ id: string }>(
        `SELECT DISTINCT merged_into AS id FROM transactions
          WHERE household_id = $1 AND merged_into = ANY($2::uuid[])
            AND (review = 'confirmed' OR cardinality(manual_fields) > 0)`,
        [householdId, ids],
      );
      for (const r of replaced.rows) held.add(r.id);
      return held;
    },
  };
}

/**
 * BUD-12 (#3025): whether the module's own jobs still hold the release of the row that is now at `version`: the
 * hand-off of the system's change that took its review state away. It is written with the release and kept for days;
 * the audit entry it writes is kept for good.
 */
export async function releaseJobExists(
  q: ModuleQueryRunner,
  householdId: string,
  id: string,
  version: number,
): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM jobs
      WHERE household_id = $1 AND name = $2 AND dedupe_key = $3 AND payload->>'actorAccountId' IS NULL
        AND payload->'audit' @> '[{"field": "review", "before": "queued", "after": null}]'::jsonb`,
    [householdId, HAND_OFF_JOB.name, `update:${id}:${version}`],
  );
  return rows.length > 0;
}
