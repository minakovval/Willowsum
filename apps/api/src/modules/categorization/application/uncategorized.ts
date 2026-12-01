import { rulesFor } from "../domain/index.ts";
import {
  attentionOf,
  flagsOnly,
  memoized,
  namesOf,
  subjectOf,
  type RuleDeps,
  type StoredRule,
} from "./rules.ts";
import type { ItemRule } from "./runs.ts";

/**
 * «Застосувати правила до транзакцій без категорії» (BUD-14@PoC FR 18, AC18–AC19; wave 2 row 244): the plan of the one
 * run — the eligible transactions without a category among the newest `scanMax` of the space, each with the rules the
 * first-match logic of a new transaction picks for it (`rulesFor`: the category from the first enabled rule that sets
 * it and needs no attention, the tags from the first with tags; the subject is `subjectOf`, as for new transactions).
 * A transaction no rule gives a category to is not in the plan. Writes nothing; the run (application/runs.ts) does.
 */
export interface UncategorizedPlan {
  readonly transactionIds: readonly string[];
  readonly rules: readonly ItemRule[];
  readonly truncated: boolean;
}

export async function uncategorizedPlan(
  deps: Pick<RuleDeps, "merchants" | "inputs" | "categories" | "accounts">,
  householdId: string,
  rules: readonly StoredRule[],
  /** Which of these transactions have a category (module categorization's own rows). */
  withCategory: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
  scanMax: number,
): Promise<UncategorizedPlan> {
  const enabled = rules.filter((r) => r.enabled);
  const { items, more } = await deps.inputs.candidates(householdId, scanMax);
  if (enabled.length === 0 || items.length === 0) return { transactionIds: [], rules: [], truncated: more };
  const had = await withCategory(items.map((r) => r.id));
  const rows = items.filter((r) => !had.has(r.id));
  const names = await namesOf(deps, householdId, rows, true);
  const lookups = memoized(deps);
  const transactionIds: string[] = [];
  const records: ItemRule[] = [];
  for (const row of rows) {
    const chosen = await rulesFor(
      enabled,
      subjectOf(row, names),
      (r) => attentionOf(lookups, householdId, r),
      (r) => flagsOnly(lookups, householdId, r),
    );
    if (chosen.category === null) continue;
    transactionIds.push(row.id);
    records.push({
      ruleId: chosen.category.id,
      categoryId: chosen.category.categoryId,
      tagRuleId: chosen.tags?.id ?? null,
      tags: chosen.tags?.tags ?? [],
    });
  }
  return { transactionIds, rules: records, truncated: more };
}
