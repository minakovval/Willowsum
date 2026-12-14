import { categoryKey } from "./category-ids.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 9, FR 10 (G15 part 1): what the person decided on the categories a file's rows name, beyond
 * «Створити категорію» (`categoriesToCreate`): «зіставити з наявною» (a label → a category of the space) and
 * «Імпортувати без категорій» (the file's rows take no category). Pure.
 */
export interface FileCategoryChoices {
  /** The batch files whose decision is «Імпортувати без категорій»: nothing is made, mapped or matched for them. */
  readonly off: ReadonlySet<string>;
  /** The label keys decided «зіставити з наявною»: file → key → the space's category. */
  readonly mapped: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The label keys decided in any way (`create`, `skip`, `map`): a name that matches is not matched again for them. */
  readonly decided: ReadonlyMap<string, ReadonlySet<string>>;
}

export function fileCategoryChoices(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): FileCategoryChoices {
  const files = new Set(reviews.map((r) => r.batchFileId));
  const off = new Set<string>();
  const mapped = new Map<string, Map<string, string>>();
  const decided = new Map<string, Set<string>>();
  for (const { decision: d } of decisions) {
    if (!files.has(d.fileId ?? "")) continue;
    if (d.kind === "file-categories" && d.mode === "none") off.add(d.fileId);
    if (d.kind !== "file-category") continue;
    const key = categoryKey(d.value);
    (decided.get(d.fileId) ?? decided.set(d.fileId, new Set()).get(d.fileId)!).add(key);
    if (d.action === "map" && d.categoryId !== undefined)
      (mapped.get(d.fileId) ?? mapped.set(d.fileId, new Map()).get(d.fileId)!).set(key, d.categoryId);
  }
  return { off, mapped, decided };
}
