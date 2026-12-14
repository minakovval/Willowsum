/**
 * IMP-08@main-flows FR 2, AC22: the steps of the import wizard, in the order of the row «Файли · Рахунки · Категорії ·
 * Перевірка · Готово» («Категорії» is in the row only for a file with the user's category column, AC25).
 */
export const DRAFT_STEPS = ["files", "accounts", "categories", "review", "result"] as const;
export type DraftStep = (typeof DRAFT_STEPS)[number];

/** The step of a draft nobody moved yet. */
export const FIRST_DRAFT_STEP: DraftStep = "files";
