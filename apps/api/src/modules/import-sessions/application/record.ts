import type { StoredApplication } from "./applications.ts";
import type { ApplyBatchesTx } from "./apply.ts";
import type { Batch } from "./batches.ts";
import type { BalanceChoice } from "./review.ts";

/**
 * The record of an applied batch in the history of imports (IMP-01@PoC FR 9; plan row 140): who and when, each file's
 * account, recipe with its version, engine and bank-profile-set versions, the counts by outcome, the balance
 * reconciliation state and a link to each original (an accepted file's). Read only, assembled from what the apply and the parse
 * stored; nothing of a row (no text, no amount) and no number of an account is in it.
 */

/** A file's balance reconciliation (FR 2 of the control sums): how the statement's printed figures met the rows. */
export const RECONCILIATIONS = [
  "agrees",
  "not-checked",
  "mismatch-updated",
  "mismatch-kept",
  "mismatch",
] as const;
export type Reconciliation = (typeof RECONCILIATIONS)[number];

export interface RecordFile {
  /** The batch file's id (the original's signed link is asked for by it). */
  readonly fileId: string;
  readonly fileName: string;
  readonly accountId: string | null;
  readonly recipe: { readonly id: string; readonly version: number | null } | null;
  readonly engineVersion: string;
  readonly profileSetVersion: string | null;
  readonly reconciliation: Reconciliation;
}

export interface BatchRecord {
  readonly batch: Batch;
  readonly application: StoredApplication;
  readonly files: readonly RecordFile[];
}

export type RecordTx = Pick<ApplyBatchesTx, "findBatch" | "files" | "parses" | "reviews" | "decisions"> & {
  /** Finished applications of the space, newest first, after the position. */
  finishedApplications(
    limit: number,
    after?: { readonly appliedAt: Date; readonly batchId: string },
  ): Promise<StoredApplication[]>;
};

/** A page of records, newest apply first: `limit + 1` are read so the caller sees whether another page follows. */
export async function batchRecords(
  tx: RecordTx,
  limit: number,
  after?: { readonly appliedAt: Date; readonly batchId: string },
): Promise<BatchRecord[]> {
  const records: BatchRecord[] = [];
  for (const application of await tx.finishedApplications(limit + 1, after)) {
    const batch = await tx.findBatch(application.batchId);
    if (!batch) continue;
    const [files, parses, reviews] = await Promise.all([
      tx.files(batch.id),
      tx.parses(batch.id),
      tx.reviews(batch.id),
    ]);
    // Only the files' balance choices: a batch's row decisions can number in the tens of thousands, and a page reads
    // up to PAGE_MAX_LIMIT + 1 batches (security review of #829).
    const slots = files.map((f) => `balance:${f.id}`);
    const decisions = slots.length ? await tx.decisions(batch.id, { limit: slots.length, slots }) : [];
    const parseOf = new Map(parses.map((p) => [p.batchFileId, p]));
    const reviewOf = new Map(reviews.map((r) => [r.batchFileId, r]));
    const choiceOf = new Map<string, BalanceChoice>();
    for (const d of decisions)
      if (d.decision.kind === "balance" && d.decision.fileId)
        choiceOf.set(d.decision.fileId, d.decision.choice);
    records.push({
      batch,
      application,
      files: files
        .filter((f) => f.fileId)
        .map((f) => {
          const parse = parseOf.get(f.id);
          const review = reviewOf.get(f.id);
          return {
            fileId: f.id,
            fileName: f.fileName,
            accountId: review?.accountId ?? parse?.accountId ?? null,
            recipe: parse?.usedRecipeId
              ? { id: parse.usedRecipeId, version: parse.usedRecipeVersion ?? null }
              : null,
            engineVersion: parse?.engineVersion ?? "",
            profileSetVersion: parse?.profileSetVersion ?? null,
            reconciliation: reconciliationOf(review, choiceOf.get(f.id) ?? null),
          };
        }),
    });
  }
  return records;
}

/** `mismatch` is a printed figure the rows did not meet; the user's balance choice says what became of it. */
export function reconciliationOf(
  review:
    | {
        readonly checks: {
          readonly flags: readonly { readonly code: string }[];
          readonly controls: readonly { readonly status: string }[];
        };
      }
    | undefined,
  choice: BalanceChoice | null,
): Reconciliation {
  if (!review) return "not-checked";
  if (review.checks.flags.some((f) => f.code === "checksum-mismatch"))
    return choice === "update" ? "mismatch-updated" : choice === "keep" ? "mismatch-kept" : "mismatch";
  return review.checks.controls.some((c) => c.status === "verified") ? "agrees" : "not-checked";
}
