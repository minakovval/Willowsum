import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { AcceptanceRow, AcceptancesTx } from "../../application/index.ts";

/** The acceptances of rules «з історії» recorded for «Відмінити» (BUD-21@main-flows FR 11; migrations/0017). */
interface AcceptanceDbRow {
  id: string;
  derivation_id: string;
  actor_account_id: string;
  rule_ids: string[];
  run_id: string | null;
  created_at: Date;
  undone_at: Date | null;
}

const row = (r: AcceptanceDbRow): AcceptanceRow => ({
  id: r.id,
  derivationId: r.derivation_id,
  actorAccountId: r.actor_account_id,
  ruleIds: r.rule_ids,
  runId: r.run_id,
  createdAt: r.created_at.getTime(),
  undoneAt: r.undone_at === null ? null : r.undone_at.getTime(),
});

export function acceptancesTx(q: HouseholdQueryRunner): AcceptancesTx {
  return {
    async insert(householdId, r) {
      await q.query(
        `INSERT INTO history_acceptances (household_id, id, derivation_id, actor_account_id, rule_ids, run_id, created_at)
         VALUES ($1, $2, $3, $4, $5::uuid[], $6, to_timestamp($7::double precision / 1000))`,
        [householdId, r.id, r.derivationId, r.actorAccountId, r.ruleIds, r.runId, r.createdAt],
      );
    },
    async lock(householdId, id) {
      const { rows } = await q.query<AcceptanceDbRow>(
        `SELECT id, derivation_id, actor_account_id, rule_ids, run_id, created_at, undone_at
           FROM history_acceptances WHERE household_id = $1 AND id = $2 FOR UPDATE`,
        [householdId, id],
      );
      return rows[0] ? row(rows[0]) : null;
    },
    async markUndone(householdId, id, at) {
      await q.query(
        `UPDATE history_acceptances SET undone_at = to_timestamp($3::double precision / 1000)
          WHERE household_id = $1 AND id = $2`,
        [householdId, id, at],
      );
    },
  };
}
