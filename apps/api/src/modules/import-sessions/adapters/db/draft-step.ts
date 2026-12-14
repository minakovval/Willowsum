import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { DraftStepTx } from "../../application/draft-step.ts";
import { DRAFT_STEPS, type DraftStep } from "../../domain/draft-step.ts";

/** The step a batch's draft was left on (IMP-08@main-flows FR 2; table `batch_draft_steps`, 0027). */
export function draftStepTx(q: HouseholdQueryRunner): DraftStepTx {
  const h = q.householdId;
  return {
    async draftStep(batchId) {
      const { rows } = await q.query<{ step: string }>(
        `SELECT step FROM batch_draft_steps WHERE household_id = $1 AND batch_id = $2`,
        [h, batchId],
      );
      const step = rows[0]?.step;
      return DRAFT_STEPS.find((s): s is DraftStep => s === step) ?? null;
    },
    async saveDraftStep(batchId, step, at) {
      await q.query(
        `INSERT INTO batch_draft_steps (household_id, batch_id, step, updated_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (household_id, batch_id) DO UPDATE SET step = EXCLUDED.step, updated_at = EXCLUDED.updated_at`,
        [h, batchId, step, at],
      );
    },
  };
}
