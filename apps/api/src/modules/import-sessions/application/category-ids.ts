import { createHash } from "node:crypto";

/**
 * IMP-08@main-flows FR 9, FR 10 (G3 part 3): the keys and ids of the categories a batch makes; a leaf file, so review.ts and
 * created-categories.ts do not import each other. The label is what the file's category column prints.
 */

/** The longest label of a decision (`CATEGORY_NAME_MAX` of review.ts, kept here so the leaf files do not import it). */
export const CATEGORY_NAME_MAX_LABEL = 60;

/**
 * A label as the decisions and the list name it: NFKC, spaces collapsed, trimmed, cut to {@link CATEGORY_NAME_MAX_LABEL}
 * UTF-16 units (the limit of a category's name, which the categories module counts the same way) without leaving half of a
 * surrogate pair at the end — a lone surrogate cannot be stored. The one cut of a label: `fileCategoryLabel` and the
 * decision's `value` both use it, so the label the list shows is the value that fills the same slot.
 */
export function cutLabel(label: string): string {
  const tidy = label.normalize("NFKC").replace(/\s+/g, " ").trim();
  const cut = tidy.slice(0, CATEGORY_NAME_MAX_LABEL);
  return /[\uD800-\uDBFF]$/.test(cut) && tidy.length > cut.length ? cut.slice(0, -1) : cut;
}

/** The label as it is compared: NFKC, lower case, spaces collapsed — the same label always has the same key. */
export const foldedLabel = (label: string): string =>
  label.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("uk");

/** The label's key (the slot of its decision, the record's key): 32 hex characters, never the label. */
export function categoryKey(label: string): string {
  return createHash("sha256")
    .update(`import-category-key:${foldedLabel(label)}`)
    .digest("hex")
    .slice(0, 32);
}

function derived(seed: string): string {
  const h = createHash("sha256").update(seed).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** The category's id: a name-based UUID of the batch, the file and the label's key — the same for the same decision. */
export const createdCategoryId = (batchId: string, fileId: string, key: string): string =>
  derived(`import-category:${batchId}:${fileId}:${key}`);

/** The id of a new group of the batch: one for each type and folded name, whichever files and categories name it. */
export const createdGroupId = (batchId: string, type: "expense" | "income", name: string): string =>
  derived(`import-category-group:${batchId}:${type}:${foldedLabel(name)}`);
