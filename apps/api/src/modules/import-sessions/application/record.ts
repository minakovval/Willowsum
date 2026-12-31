import type { CheckKind, CheckStatus } from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { StoredApplication } from "./applications.ts";
import type { ApplyBatchesTx } from "./apply.ts";
import type { Batch } from "./batches.ts";
import { CREATED_ACCOUNTS_MAX, type CreatedAccountsTx } from "./created-accounts.ts";
import { CREATED_CATEGORIES_MAX, type CreatedCategoriesTx } from "./created-categories.ts";
import { ownAccountOf, type BalanceChoice } from "./review.ts";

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
  /** ENG-07@engine FR 6, FR 1: the checks of the file's reading; null — none were recorded. */
  readonly checks: readonly RecordCheck[] | null;
}

/** ENG-07@engine FR 1: a check's state; «impossible» (no figure to compare) is never «passed». */
export const CHECK_STATES = ["passed", "failed", "impossible"] as const;
export type CheckState = (typeof CHECK_STATES)[number];
const STATE_OF: Readonly<Record<CheckStatus, CheckState>> = {
  verified: "passed",
  mismatch: "failed",
  "not-checked": "impossible",
};

export interface RecordCheck {
  readonly kind: CheckKind;
  readonly state: CheckState;
  /** A check of one currency's series in a statement of several. */
  readonly currency: string | null;
}

/** An account the batch made from its files (IMP-01@main-flows FR 4): ids only, never a name or a number. */
export interface RecordCreatedAccount {
  readonly fileId: string;
  readonly accountId: string;
}

/** A category the batch made from its files (IMP-01@main-flows FR 4); `groupMade` — the batch made its group too. */
export interface RecordCreatedCategory {
  readonly fileId: string;
  readonly categoryId: string;
  readonly groupId: string;
  readonly groupMade: boolean;
}

export interface BatchRecord {
  readonly batch: Batch;
  readonly application: StoredApplication;
  readonly files: readonly RecordFile[];
  readonly createdAccounts: readonly RecordCreatedAccount[];
  readonly createdCategories: readonly RecordCreatedCategory[];
  /**
   * BUD-21@main-flows AC2: the number of transactions the import wrote — the counts of the outcomes that write one
   * (`import`, `repeat`, `merge`, `possible-duplicate`, `replace`), the same figure the history shows as «Імпортовано».
   */
  readonly transactions: number;
}

const WRITING_OUTCOMES = ["import", "repeat", "merge", "possible-duplicate", "replace"] as const;

/** The number of transactions an application wrote (BUD-21@main-flows AC2). */
export const transactionsWritten = (counts: Readonly<Record<string, number>>): number =>
  WRITING_OUTCOMES.reduce((n, k) => n + (counts[k] ?? 0), 0);

export type RecordTx = Pick<ApplyBatchesTx, "findBatch" | "files" | "parses" | "reviews" | "decisions"> &
  CreatedAccountsTx &
  CreatedCategoriesTx & {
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
    const [files, parses, reviews, madeAccounts, madeCategories] = await Promise.all([
      tx.files(batch.id),
      tx.parses(batch.id),
      tx.reviews(batch.id),
      tx.createdAccounts(batch.id, CREATED_ACCOUNTS_MAX),
      tx.createdCategories(batch.id, CREATED_CATEGORIES_MAX),
    ]);
    // Only the files' balance choices and own-account decisions: a batch's row decisions can number in the tens of
    // thousands, and a page reads up to PAGE_MAX_LIMIT + 1 batches (security review of #829).
    const slots = files.flatMap((f) => [`balance:${f.id}`, `file-account:${f.id}:${OWN_ACCOUNT}`]);
    const decisions = slots.length ? await tx.decisions(batch.id, { limit: slots.length, slots }) : [];
    const parseOf = new Map(parses.map((p) => [p.batchFileId, p]));
    const reviewOf = new Map(reviews.map((r) => [r.batchFileId, r]));
    const at = new Map(decisions.map((d) => [d.slot, d.decision]));
    const choiceOf = new Map<string, BalanceChoice>();
    for (const d of decisions)
      if (d.decision.kind === "balance" && d.decision.fileId)
        choiceOf.set(d.decision.fileId, d.decision.choice);
    records.push({
      batch,
      application,
      createdAccounts: madeAccounts.map((a) => ({ fileId: a.fileId, accountId: a.accountId })),
      createdCategories: madeCategories.map((c) => ({
        fileId: c.fileId,
        categoryId: c.categoryId,
        groupId: c.groupId,
        groupMade: c.groupMade,
      })),
      transactions: transactionsWritten(application.result.counts),
      files: files
        .filter((f) => f.fileId)
        .map((f) => {
          const parse = parseOf.get(f.id);
          const review = reviewOf.get(f.id);
          // The account the person decided on (made, existing or another file's) wins over the bound one.
          const decided = review ? ownAccountOf(review, at) : null;
          return {
            fileId: f.id,
            fileName: f.fileName,
            accountId: decided ?? review?.accountId ?? parse?.accountId ?? null,
            recipe: parse?.usedRecipeId
              ? { id: parse.usedRecipeId, version: parse.usedRecipeVersion ?? null }
              : null,
            engineVersion: parse?.engineVersion ?? "",
            profileSetVersion: parse?.profileSetVersion ?? null,
            reconciliation: reconciliationOf(review, choiceOf.get(f.id) ?? null),
            checks:
              review?.checks.controls.map((c) => ({
                kind: c.kind,
                state: STATE_OF[c.status],
                currency: c.currency ?? null,
              })) ?? null,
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
