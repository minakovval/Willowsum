import { OWN_ACCOUNT } from "./account-ids.ts";
import { categoryKey, createdCategoryId, createdGroupId } from "./category-ids.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 9, FR 10, IMP-16@main-flows FR 3 (G3 part 3): the categories a batch makes from the category
 * columns of its files. The person's «Створити категорію» is a decision (nothing is made before «Застосувати»); the
 * apply makes the category (and its new group, if the person asked for one) under ids derived from the batch, the file
 * and the label, so a retried apply finds them, and records them as made by the batch (the record «створено цим
 * пакетом» that «Скасувати імпорт» reads). Pure: no clock, no I/O.
 */

/** What the apply makes: one category of one file (and, with `newGroup`, its group). */
export interface CategoryToCreate {
  readonly fileId: string;
  /** The label's key (the slot of the decision). */
  readonly key: string;
  /** The id the category is made under (derived, never chosen by a client). */
  readonly categoryId: string;
  readonly name: string;
  /** The group the category goes to: the space's own, or a new one with the id derived from the batch. */
  readonly group:
    | { readonly kind: "existing"; readonly id: string }
    | {
        readonly kind: "new";
        readonly id: string;
        readonly name: string;
        readonly type: "expense" | "income";
      };
}

/** The categories the batch's decisions say to create, in the order of the files and the labels' keys. */
export function categoriesToCreate(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): readonly CategoryToCreate[] {
  const out: CategoryToCreate[] = [];
  // G15 part 1: «Імпортувати без категорій» — nothing of the file is made, whatever its labels were decided.
  // And of a skipped file («Пропустити» on its own account): none of its rows are written.
  const off = new Set(
    decisions.flatMap((d) =>
      (d.decision.kind === "file-categories" && d.decision.mode === "none") ||
      (d.decision.kind === "file-account" &&
        d.decision.account === OWN_ACCOUNT &&
        d.decision.action === "skip")
        ? [d.decision.fileId]
        : [],
    ),
  );
  for (const f of reviews) {
    if (off.has(f.batchFileId)) continue;
    const own = decisions
      .flatMap((d) =>
        d.decision.kind === "file-category" && d.decision.fileId === f.batchFileId ? [d.decision] : [],
      )
      .filter((d) => d.action === "create" && d.name)
      .sort((a, b) => (categoryKey(a.value) < categoryKey(b.value) ? -1 : 1));
    for (const d of own) {
      const key = categoryKey(d.value);
      out.push({
        fileId: f.batchFileId,
        key,
        categoryId: createdCategoryId(f.batchId, f.batchFileId, key),
        name: d.name!,
        group: d.newGroup
          ? {
              kind: "new",
              id: createdGroupId(f.batchId, d.newGroup.type, d.newGroup.name),
              name: d.newGroup.name,
              type: d.newGroup.type,
            }
          : { kind: "existing", id: d.groupId! },
      });
    }
  }
  return out;
}

/** The ports the batch's record of made categories needs in its transaction. */
export interface CreatedCategoriesTx {
  /** Writes what the apply is about to make; a row already there stays (a retried apply). */
  recordCreatedCategories(
    batchId: string,
    rows: readonly {
      readonly fileId: string;
      readonly key: string;
      readonly categoryId: string;
      readonly groupId: string;
      readonly groupMade: boolean;
    }[],
    at: Date,
    /**
     * True — the category has just been made: the row takes the group it was made in (an earlier, refused apply may have
     * recorded another group before the person changed the decision).
     */
    made?: boolean,
  ): Promise<void>;
  /** The batch's made categories, at most `limit`, in the order of file and key. */
  createdCategories(batchId: string, limit: number): Promise<readonly CreatedCategory[]>;
}

export interface CreatedCategory {
  readonly fileId: string;
  readonly key: string;
  readonly categoryId: string;
  readonly groupId: string;
  /** The batch made the group too (a new one): «Скасувати імпорт» may remove it once no category is in it. */
  readonly groupMade: boolean;
  readonly createdAt: Date;
}

/** A batch has at most this many made categories the read answers (far above any batch). */
export const CREATED_CATEGORIES_MAX = 500;

/** The apply could not make a category of the batch: nothing of the batch is written. */
export class ApplyCategoryRefused extends Error {
  readonly fileId: string;
  readonly key: string;
  /** `invalid` — the categories module refuses the data (or the group); `duplicate` — the space has this name: take it instead. */
  readonly issue: "category-invalid" | "category-duplicate";

  constructor(fileId: string, key: string, issue: ApplyCategoryRefused["issue"]) {
    super(`The category ${key} of file ${fileId} cannot be made: ${issue}`);
    this.name = "ApplyCategoryRefused";
    this.fileId = fileId;
    this.key = key;
    this.issue = issue;
  }
}

/** Whether `error` is {@link ApplyCategoryRefused}. */
export const isCategoryRefused = (error: unknown): error is ApplyCategoryRefused =>
  error instanceof ApplyCategoryRefused;

export { categoryKey, createdCategoryId, createdGroupId } from "./category-ids.ts";
