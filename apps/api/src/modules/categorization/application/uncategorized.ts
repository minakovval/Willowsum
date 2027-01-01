import { rulesFor } from "../domain/index.ts";
import {
  allowedCategory,
  importChoice,
  lastManualByMerchant,
  placeKeys,
  type ManualAmong,
} from "./import-categories.ts";
import {
  attentionOf,
  flagsOnly,
  memoized,
  namesOf,
  subjectOf,
  type RuleDeps,
  type RuleInputRow,
  type StoredRule,
} from "./rules.ts";
import { isImportSource, type ImportSource, type ItemRule } from "./runs.ts";

/**
 * «Поставити категорії транзакціям без категорії» (BUD-14@PoC FR 18, AC18–AC19, AC22–AC26; wave 2 row 244): the plan of
 * the one run — the eligible transactions without a category among the newest `scanMax` of the space, each with the rules the
 * first-match logic of a new transaction picks for it (`rulesFor`: the category from the first enabled rule that sets
 * it and needs no attention, the tags from the first with tags; the subject is `subjectOf`, as for new transactions).
 * An imported transaction no rule gives a category to takes it, with `manualAmong`, from the sources of the import in
 * their order (`importChoice`): «як раніше», «з банку», «за словником» (the base of places last); without `manualAmong` (the flag
 * `categorization.import-categories` is off) only the rules are used, as for a transaction entered by hand. One that
 * nothing gives a category to is not in the plan. No read per transaction. Writes nothing; the run
 * (application/runs.ts) does.
 */
export interface UncategorizedPlan {
  readonly transactionIds: readonly string[];
  readonly rules: readonly ItemRule[];
  readonly truncated: boolean;
}

export async function uncategorizedPlan(
  deps: Pick<RuleDeps, "merchants" | "inputs" | "categories" | "accounts" | "systemCategories" | "places">,
  householdId: string,
  rules: readonly StoredRule[],
  /** Which of these transactions have a category (module categorization's own rows). */
  withCategory: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
  scanMax: number,
  /** The categories set by hand of the space's transactions, for «як раніше»; null — only the rules. */
  manualAmong: ManualAmong | null = null,
): Promise<UncategorizedPlan> {
  const enabled = rules.filter((r) => r.enabled);
  const { items, more } = await deps.inputs.candidates(householdId, scanMax);
  if ((enabled.length === 0 && manualAmong === null) || items.length === 0)
    return { transactionIds: [], rules: [], truncated: more };
  const had = await withCategory(items.map((r) => r.id));
  const rows = items.filter((r) => !had.has(r.id));
  const names = await namesOf(deps, householdId, rows, true);
  const lookups = memoized(deps);
  const byRules = (row: RuleInputRow) =>
    rulesFor<StoredRule>(
      enabled,
      subjectOf(row, names),
      (r) => attentionOf(lookups, householdId, r),
      (r) => flagsOnly(lookups, householdId, r),
    );
  const choices: { row: RuleInputRow; chosen: Awaited<ReturnType<typeof byRules>> }[] = [];
  for (const row of rows) choices.push({ row, chosen: await byRules(row) });
  const sourced = manualAmong
    ? await importSources(
        deps,
        lookups,
        manualAmong,
        householdId,
        choices.flatMap((c) => (c.chosen.category === null && c.row.imported === true ? [c.row] : [])),
        names,
      )
    : new Map<string, Sourced>();
  const transactionIds: string[] = [];
  const records: ItemRule[] = [];
  for (const { row, chosen } of choices) {
    if (chosen.category === null) {
      const next = sourced.get(row.id);
      if (!next) continue;
      transactionIds.push(row.id);
      records.push({ ruleId: null, ...next, tagRuleId: null, tags: [] });
      continue;
    }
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

interface Sourced {
  readonly categoryId: string;
  readonly source: ImportSource;
}

/**
 * What `importChoice` gives each of these imported rows, by id, with the space's data read once: the tree and «як
 * раніше» of every merchant of `rows`, a category and an account's kind once each. The base of places is asked last and
 * for all its rows together (`placeKeys`).
 */
async function importSources(
  deps: Pick<RuleDeps, "merchants" | "inputs" | "accounts" | "systemCategories" | "places">,
  lookups: Pick<RuleDeps, "categories">,
  manualAmong: ManualAmong,
  householdId: string,
  rows: readonly RuleInputRow[],
  names: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, Sourced>> {
  const sourced = new Map<string, Sourced>();
  if (rows.length === 0) return sourced;
  const allowed = allowedCategory(lookups, householdId);
  const merchantOf = (row: RuleInputRow) =>
    row.counterparty === null ? undefined : names.get(row.counterparty);
  const tree = (await deps.systemCategories?.(householdId)) ?? new Map<string, string>();
  const last = await lastManualByMerchant(
    { categories: lookups.categories, merchants: deps.merchants, inputs: deps.inputs },
    manualAmong,
    householdId,
    new Set(rows.flatMap((r) => merchantOf(r) ?? [])),
  );
  const loans = new Map<string, boolean>();
  const choose = async (row: RuleInputRow, place: (loan: boolean) => Promise<string | null>) => {
    if (!loans.has(row.accountId))
      loans.set(row.accountId, (await deps.accounts.kindOf?.(householdId, row.accountId)) === "loan");
    const loan = loans.get(row.accountId)!;
    const next = await importChoice(row, {
      merchant: last.get(merchantOf(row) ?? "") ?? null,
      loan,
      tree,
      allowed,
      place: () => place(loan),
    });
    if (next.categoryId !== null && isImportSource(next.source))
      sourced.set(row.id, { categoryId: next.categoryId, source: next.source });
  };
  const waiting: { row: RuleInputRow; loan: boolean }[] = [];
  for (const row of rows)
    await choose(row, async (loan) => {
      waiting.push({ row, loan });
      return null;
    });
  const keys = await placeKeys(deps, householdId, waiting);
  for (const { row } of waiting) if (keys.has(row.id)) await choose(row, async () => keys.get(row.id)!);
  return sourced;
}
