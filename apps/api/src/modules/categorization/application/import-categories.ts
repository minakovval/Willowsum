import {
  UNCATEGORIZED,
  categoryAllowed,
  keyOfBankCategory,
  keyOfKeyword,
  keyOfMcc,
  pickCategory,
  proposalApplies,
} from "../domain/index.ts";
import { categoryAudit, type RuleDeps, type RulesTx } from "./rules.ts";
import { writeCategory, type CategorizationTx } from "./transaction-categories.ts";

/**
 * BUD-01@PoC FR 4, AC1, AC9–AC11 (wave 2 row 20, import part): the category of an imported transaction after the user's
 * rules (`applyRulesToNew`) — «остання ручна категорія цього мерчанта в просторі» («як раніше»), the category of the
 * bank (`bank_category` of the statement row, «з банку»), the built-in dictionary of keywords and MCC («за словником»);
 * none of them — «Без категорії». The first source that has an allowed category decides (`pickCategory`); a category
 * set by hand or by a higher source is never replaced (`proposalApplies`). Runs in the job of `transactions.created`.
 */

/** How many of the space's newest manual categories «як раніше» looks through (one read, no scan of the history). */
export const MANUAL_SCAN = 500;

export interface ImportCategoryDeps extends Pick<RuleDeps, "categories" | "merchants" | "inputs"> {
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
): Promise<"applied" | "none" | "conflict"> {
  const row = (await deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  // Only a row of a statement: a transaction entered by hand has the category the user chose (FR 4: «під час імпорту»).
  if (!row || !row.eligible || row.imported !== true) return "none";
  const current = (await tx.lock(householdId, transactionId)) ?? UNCATEGORIZED;
  if (current.source === "manual" || current.source === "rule") return "none";

  const allowed = async (id: string | null | undefined): Promise<string | null> =>
    id !== null && id !== undefined && categoryAllowed(await deps.categories.category(householdId, id))
      ? id
      : null;
  const tree = deps.systemCategories ? await deps.systemCategories(householdId) : new Map<string, string>();
  const byKey = async (key: string | null) => (key === null ? null : allowed(tree.get(key)));

  const merchant = await lastManualOfMerchant(tx, deps, householdId, row.id, row.counterparty);
  const next = pickCategory({
    merchant,
    bank: merchant !== null ? null : await byKey(keyOfBankCategory(row.bankCategory ?? null)),
    dictionary:
      merchant !== null
        ? null
        : ((await byKey(keyOfMcc(row.mcc ?? null))) ?? (await byKey(keyOfKeyword(row.counterparty)))),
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

/**
 * FR 4 «остання ручна категорія цього мерчанта в просторі»: of the space's newest manual categories, the first of a
 * transaction (not this one) of the same shown merchant whose category is still allowed and not hidden; null — none.
 */
async function lastManualOfMerchant(
  tx: CategorizationTx,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
  counterparty: string | null,
): Promise<string | null> {
  if (counterparty === null) return null;
  const merchant = (await deps.merchants.names(householdId, [counterparty])).get(counterparty);
  if (merchant === undefined) return null;
  const recent = (await tx.recentManual(householdId, MANUAL_SCAN)).filter(
    (r) => r.transactionId !== transactionId,
  );
  if (recent.length === 0) return null;
  const inputs = await deps.inputs.inputs(
    householdId,
    recent.map((r) => r.transactionId),
  );
  const counterparties = [...new Set(recent.flatMap((r) => inputs.get(r.transactionId)?.counterparty ?? []))];
  const names =
    counterparties.length === 0
      ? new Map<string, string>()
      : await deps.merchants.knownNames(householdId, counterparties);
  for (const r of recent) {
    const other = inputs.get(r.transactionId)?.counterparty;
    if (other === undefined || other === null || names.get(other) !== merchant) continue;
    const facts = await deps.categories.category(householdId, r.categoryId);
    if (categoryAllowed(facts) && facts!.state !== "hidden") return r.categoryId;
  }
  return null;
}
