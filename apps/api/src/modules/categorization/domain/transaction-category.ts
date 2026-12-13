/**
 * The category of a transaction (BUD-01@PoC FR 1, FR 4, FR 5, FR 9; FIN-03@PoC FR 15). Pure rules, no I/O.
 *
 * «Без категорії» is not a category but the state of a transaction without one (FR 1): no category and the source
 * «немає». Every category set keeps its source (FR 4): «вручну», «з файлу», «за правилом», «як раніше», «з банку»,
 * «за словником».
 */

/**
 * BUD-01@main-flows FR 4 (the single description of the priority): where a category came from, highest priority first —
 * «вручну» > «з файлу» (the category column of the user's own table, matched to a category of the space on the step
 * «Категорії») > «за правилом» > «як раніше» > «з банку» > «за словником»; «немає» — «Без категорії». «З файлу» is a source
 * of its own, never «вручну»: a category the user changes in Willowsum becomes «вручну».
 */
export const CATEGORY_SOURCES = ["manual", "file", "rule", "merchant", "bank", "dictionary", "none"] as const;
export type CategorySource = (typeof CATEGORY_SOURCES)[number];

/** A transaction's category as stored: null with the source `none` — «Без категорії». */
export interface TransactionCategory {
  readonly categoryId: string | null;
  readonly source: CategorySource;
}

export const UNCATEGORIZED: TransactionCategory = Object.freeze({ categoryId: null, source: "none" });

/**
 * The sources the user decided, which no rule, import or dictionary overwrites (BUD-14@main-flows «Захист ручних змін»,
 * BUD-01@main-flows FR 4): «вручну» and «з файлу».
 */
export const PROTECTED_SOURCES: readonly CategorySource[] = ["manual", "file"];

/** Whether a category of this source is the user's own decision (see {@link PROTECTED_SOURCES}). */
export const isProtectedSource = (source: CategorySource): boolean => PROTECTED_SOURCES.includes(source);

/** The rank of a source (0 — «вручну», the highest; FR 4 «перше спрацювання вирішує»). */
export function rankOf(source: CategorySource): number {
  return CATEGORY_SOURCES.indexOf(source);
}

/**
 * FR 4 and the business rule «Пріоритет категорії»: the category of a transaction from the candidates of each source
 * — the first source that has one decides; none — «Без категорії». The system guesses nothing beyond this list.
 */
export function pickCategory(
  candidates: Partial<Record<Exclude<CategorySource, "none">, string | null | undefined>>,
): TransactionCategory {
  for (const source of CATEGORY_SOURCES) {
    if (source === "none") break;
    const id = candidates[source];
    if (typeof id === "string") return { categoryId: id, source };
  }
  return UNCATEGORIZED;
}

/**
 * Whether an automatic proposal (`next`, never «вручну») may replace the category a transaction has: only one of a
 * higher-priority source than the current one, and never a category set by hand or taken from the user's file (edge case «Банк змінив категорію після
 * ручної зміни — ручна категорія зберігається»). A change by the user (FR 5, AC8) is not a proposal: it always applies.
 */
export function proposalApplies(current: TransactionCategory, next: TransactionCategory): boolean {
  if (next.source === "manual" || next.source === "none") return false;
  if (isProtectedSource(current.source)) return false;
  return rankOf(next.source) <= rankOf(current.source);
}

/** Facts of a transaction that decide whether its own category may change (from module transactions). */
export interface CategorizableFacts {
  /** A side of a transfer between own accounts: «Переказ», neither income nor expense (FR 7; FIN-03 FR 7). */
  readonly transfer: boolean;
  /** Split into parts: the parts have the categories (FR 6). */
  readonly split: boolean;
  /** A duplicate merged into another: changes only through «Роз'єднати» (FIN-03 FR 11). */
  readonly merged: boolean;
}

export type CategorizableIssue = "in_transfer" | "split" | "merged";

/**
 * Why a user's change of the category is refused, or null. A transfer side has «Переказ» (FR 7); a split transaction
 * has its parts' categories (FR 6, FIN-03 FR 23); a merged duplicate is read only (FIN-03 FR 11).
 */
export function refusal(facts: CategorizableFacts): CategorizableIssue | null {
  if (facts.merged) return "merged";
  if (facts.transfer) return "in_transfer";
  if (facts.split) return "split";
  return null;
}

/** A category of the space's tree as this module checks it (FR 9; from module categories). */
export interface CategoryFacts {
  readonly kind: "expense" | "income" | "service";
  readonly state: "active" | "hidden" | "retired";
  /** FR 8: the category in use its records went to; null (or absent) unless merged. */
  readonly mergedInto?: string | null;
  /** The system tree's key (module categories): `transfer` — «Переказ», `adjustment` — «Коригування». */
  readonly systemKey?: string | null;
}

/**
 * FR 9: a transaction takes only a category of its space's tree that is in use: unknown, of another space, merged away
 * (`retired`) or a service one («Переказ», «Коригування» — the system's, FR 1, FR 7) is «not found». A hidden one is
 * allowed (its transactions count in «Інше»). Its type is not checked against the amount's sign: a refund gets the
 * category of the purchase (FR 1 «Повернення коштів … отримує категорію початкової покупки»).
 */
export function categoryAllowed(category: CategoryFacts | null): boolean {
  return category !== null && category.state !== "retired" && category.kind !== "service";
}

/**
 * BUD-21@PoC FR 16 (row 236): a rule's action «категорія „Переказ“» — the space's service category «Переказ». Such a
 * rule never gives a transaction that category (BUD-01 FR 7: only a confirmed transfer has it): a new transaction it
 * matches goes to «Пари» as a one-sided transfer awaiting «Це переказ» or «Це не переказ» (IMP-03 FR 8, FR 14); the
 * category comes from the lower rules (owner, 2026-11-30, option а).
 */
export function isTransferCategory(category: CategoryFacts | null): boolean {
  return category !== null && category.kind === "service" && category.systemKey === "transfer";
}
