import { normalizeDescription } from "../../merchants/index.ts";
import {
  UNCATEGORIZED,
  categoryAllowed,
  isProtectedSource,
  keyOfBankCategory,
  keyOfImportKeyword,
  keyOfKnownShop,
  keyOfMcc,
  pickCategory,
  proposalApplies,
} from "../domain/index.ts";
import { categoryAudit, type RuleDeps, type RulesTx } from "./rules.ts";
import { writeCategory, type CategorizationTx } from "./transaction-categories.ts";

/**
 * BUD-01@PoC FR 4, AC1, AC9–AC11 (wave 2 row 20, import part): the category of an imported transaction after the user's
 * rules (`applyRulesToNew`) — «остання ручна категорія цього мерчанта в просторі» («як раніше»), the category of the
 * bank (`bank_category` of the statement row, «з банку»), the built-in dictionary of MCC, known shops (BUD-14@main-flows) and keywords («за
 * словником»);
 * none of them — «Без категорії». The first source that has an allowed category decides (`pickCategory`); a category
 * set by hand or by a higher source is never replaced (`proposalApplies`). Runs in the job of `transactions.created`.
 */

export interface ImportCategoryDeps extends Pick<
  RuleDeps,
  "categories" | "merchants" | "inputs" | "accounts"
> {
  /**
   * The space's system categories by their stable key (module categories' directory): the category a merged one went
   * to for a merged one, none for a missing one. Absent — the bank's category and the dictionary give nothing.
   */
  readonly systemCategories?: (householdId: string) => Promise<ReadonlyMap<string, string>>;
}

export async function applyImportCategories(
  tx: CategorizationTx,
  rulesTx: Pick<RulesTx, "enqueueAudit">,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
  /**
   * BUD-01@main-flows FR 2, FR 4, AC1 (G6 part 2): the category of the space the user's own file names for the row
   * (`transactions.created`); it is the first source — above the rule, «як раніше», the bank and the dictionary — and
   * with `only` (the import-categories flag is off) the only one tried.
   */
  file?: { readonly categoryId: string; readonly only: boolean },
): Promise<"applied" | "none" | "conflict"> {
  const row = (await deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  // Only a row of a statement: a transaction entered by hand has the category the user chose (FR 4: «під час імпорту»).
  if (!row || !row.eligible || row.imported !== true) return "none";
  const current = (await tx.lock(householdId, transactionId)) ?? UNCATEGORIZED;
  // A rule's category stays under the later sources, but never over the file's (FR 2: «з файлу» is above «за правилом»).
  if (isProtectedSource(current.source) || (current.source === "rule" && !file)) return "none";

  const allowed = async (id: string | null | undefined): Promise<string | null> =>
    id !== null && id !== undefined && categoryAllowed(await deps.categories.category(householdId, id))
      ? id
      : null;
  const fromFile = file ? await allowed(file.categoryId) : null;
  if (fromFile === null && file?.only) return "none";
  const tree = deps.systemCategories ? await deps.systemCategories(householdId) : new Map<string, string>();
  const byKey = async (key: string | null) => (key === null ? null : allowed(tree.get(key)));

  // IMP-01 FR 17: the bank's interest is a loan statement's operation — only an account of the kind «Кредит» has it.
  const loan = (await deps.accounts.kindOf?.(householdId, row.accountId)) === "loan";
  const merchant =
    fromFile !== null ? null : await lastManualOfMerchant(tx, deps, householdId, row.id, row.counterparty);
  const next = pickCategory({
    file: fromFile,
    merchant,
    bank:
      merchant !== null || fromFile !== null
        ? null
        : await byKey(keyOfBankCategory(row.bankCategory ?? null)),
    dictionary:
      merchant !== null || fromFile !== null
        ? null
        : ((await byKey(keyOfMcc(row.mcc ?? null))) ??
          (await byKey(knownShop(row.counterparty, row.amount))) ??
          (await byKey(keyOfImportKeyword(row.counterparty, row.amount, loan)))),
  });
  if (next.categoryId === null) return "none";
  if (
    !proposalApplies(current, next) ||
    (current.categoryId === next.categoryId && current.source === next.source)
  )
    return "none";
  const outcome = await writeCategory(tx, householdId, transactionId, next);
  if (outcome.kind === "conflict") return "conflict";
  if (outcome.kind === "unchanged") return "none";
  await rulesTx.enqueueAudit(householdId, categoryAudit(null, transactionId, outcome, next));
  return "applied";
}

/** BUD-14@main-flows: the directory reads the name as module merchants cleans it, then as the bank wrote it. */
function knownShop(counterparty: string | null, amount: string): string | null {
  if (counterparty === null) return null;
  return keyOfKnownShop([normalizeDescription(counterparty)?.name, counterparty], amount);
}

/**
 * FR 4, AC10 «остання ручна категорія цього мерчанта в просторі»: the transactions of the shown merchant are found by
 * their counterparties (the index of the counterparty), whatever number of other manual changes lie after them; of
 * their manual categories the latest (not this transaction's) whose category is still allowed and not hidden; null —
 * none.
 */
async function lastManualOfMerchant(
  tx: CategorizationTx,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
  counterparty: string | null,
): Promise<string | null> {
  if (counterparty === null || !deps.inputs.counterparties || !deps.inputs.idsOfCounterparties) return null;
  const merchant = (await deps.merchants.names(householdId, [counterparty])).get(counterparty);
  if (merchant === undefined) return null;
  const all = await deps.inputs.counterparties(householdId);
  const names =
    all.length === 0 ? new Map<string, string>() : await deps.merchants.knownNames(householdId, all);
  const own = all.filter((c) => names.get(c) === merchant);
  const ids = (await deps.inputs.idsOfCounterparties(householdId, own)).filter((id) => id !== transactionId);
  for (const r of await latestFirst(deps, householdId, await tx.manualAmong(householdId, ids))) {
    const facts = await deps.categories.category(householdId, r.categoryId);
    if (categoryAllowed(facts) && facts!.state !== "hidden") return r.categoryId;
  }
  return null;
}

/**
 * BUD-01@main-flows AC4: the latest decision first — by the time the category was set (a manual change: its time; a
 * category «з файлу»: the time its import was applied); among rows set at the same instant (one import) the later
 * transaction date, then the id.
 */
async function latestFirst(
  deps: Pick<ImportCategoryDeps, "inputs">,
  householdId: string,
  rows: readonly { readonly transactionId: string; readonly categoryId: string; readonly setAt: number }[],
): Promise<readonly { readonly transactionId: string; readonly categoryId: string }[]> {
  const sizes = new Map<number, number>();
  for (const r of rows) sizes.set(r.setAt, (sizes.get(r.setAt) ?? 0) + 1);
  const tied = rows.filter((r) => (sizes.get(r.setAt) ?? 0) > 1).map((r) => r.transactionId);
  const dates = new Map<string, string>();
  for (let i = 0; i < tied.length; i += 500)
    for (const [id, input] of await deps.inputs.inputs(householdId, tied.slice(i, i + 500)))
      dates.set(id, input.date);
  return [...rows].sort(
    (a, b) =>
      b.setAt - a.setAt ||
      (dates.get(b.transactionId) ?? "").localeCompare(dates.get(a.transactionId) ?? "") ||
      a.transactionId.localeCompare(b.transactionId),
  );
}
