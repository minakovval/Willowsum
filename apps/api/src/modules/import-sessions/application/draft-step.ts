import { FIRST_DRAFT_STEP, type DraftStep } from "../domain/draft-step.ts";
import { BatchNotFoundError, type BatchesTx } from "./batches.ts";

/** The table `batch_draft_steps` (IMP-08@main-flows FR 2): the step a batch's draft was left on. */
export interface DraftStepTx {
  draftStep(batchId: string): Promise<DraftStep | null>;
  saveDraftStep(batchId: string, step: DraftStep, at: Date): Promise<void>;
}

/** The step the draft is on; a draft nobody moved is on the first one. */
export async function currentDraftStep(tx: DraftStepTx, batchId: string): Promise<DraftStep> {
  return (await tx.draftStep(batchId)) ?? FIRST_DRAFT_STEP;
}

/**
 * The person moved to `step` (AC22: «×» keeps the draft on the step it was left on). Only the viewer's own draft:
 * another user's, an applied or unknown batch is «not found». The draft's 30 days do not restart — only «Продовжити
 * імпорт» does that.
 */
export async function moveDraftStep(
  deps: { now(): Date },
  batches: BatchesTx,
  tx: DraftStepTx,
  viewerId: string,
  batchId: string,
  step: DraftStep,
): Promise<DraftStep> {
  const draft = await batches.draft();
  if (!draft || draft.id !== batchId || draft.createdBy !== viewerId) throw new BatchNotFoundError();
  await tx.saveDraftStep(batchId, step, deps.now());
  return step;
}
