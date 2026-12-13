import { categoryKey, CATEGORY_NAME_MAX_LABEL } from "./category-ids.ts";

/**
 * BUD-01@main-flows FR 2, FR 4, IMP-08@main-flows FR 9 (G6 part 2): the category a table row names in the user's own
 * columns, as the batch reads it. Pure; the one place that says what «the label of a row» is, so the decisions
 * (`file-category`, slot = `categoryKey(label)`), the apply and the G15 list of labels with counts agree.
 */

/** The label a row names: its subcategory, else its category (the leaf, as BUD-21's labels); null — the row names none. */
export function fileCategoryLabel(row: {
  readonly category?: string | null;
  readonly subcategory?: string | null;
}): string | null {
  for (const cell of [row.subcategory, row.category]) {
    const label = Array.from((cell ?? "").normalize("NFKC").replace(/\s+/g, " ").trim())
      .slice(0, CATEGORY_NAME_MAX_LABEL)
      .join("");
    if (label !== "") return label;
  }
  return null;
}

/** The key of a row's label (the slot of its decision); null — the row names none. */
export function fileCategoryKey(row: Parameters<typeof fileCategoryLabel>[0]): string | null {
  const label = fileCategoryLabel(row);
  return label === null ? null : categoryKey(label);
}
