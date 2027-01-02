import { normalizeDescription } from "../../merchants/index.ts";
import { keyOfMcc, lookUpShop } from "../domain/index.ts";
import { allowedCategory, type ImportCategoryDeps } from "./import-categories.ts";
import type { CategorizationTx } from "./transaction-categories.ts";

/**
 * BUD-12 (owner, 2027-01-01): «Операція з файлу не потрапляє в «До розбору», якщо категорію визначено за правилом
 * людини, кодом магазину або списком відомих магазинів». Which rows of an import have such a category; module
 * transactions decides whether the row may leave the queue (`ReviewRelease`). «Як раніше» — the person's own last
 * category of the merchant — counts as the person's rule. The bank's label, a keyword and the base of places do not.
 */

/** Module transactions' `ReviewRelease`: takes the rows still fit for it out of «До розбору». */
export interface ReviewReleasePort {
  release(
    householdId: string,
    ids: readonly string[],
    stillDecided: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
  ): Promise<readonly string[]>;
}

/** The category a row was decided to have, and its version: a later change of it ends the decision. */
export interface ReliableCategory {
  readonly categoryId: string;
  readonly version: number;
}

/** The row's category when it is reliable and an expense one; null — the person is asked. Read only. */
export async function reliableCategory(
  tx: Pick<CategorizationTx, "read">,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
): Promise<ReliableCategory | null> {
  const current = (await tx.read(householdId, [transactionId])).get(transactionId);
  if (!current || current.categoryId === null) return null;
  const { categoryId, source, version } = current;
  if (source !== "rule" && source !== "merchant" && source !== "dictionary") return null;
  // A transfer is a service category, and money spent is not an income one: both are for the person.
  if ((await deps.categories.category(householdId, categoryId))?.kind !== "expense") return null;
  if (source !== "dictionary") return { categoryId, version };
  // «за словником» is also a keyword or the base of places: only the MCC and the list of known shops are reliable.
  const row = (await deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  if (!row || !deps.systemCategories) return null;
  const tree = await deps.systemCategories(householdId);
  const allowed = allowedCategory(deps, householdId);
  const of = async (key: string | null) => (key === null ? null : allowed(tree.get(key)));
  const cleaned = normalizeDescription(row.counterparty ?? "")?.name;
  const known =
    (await of(keyOfMcc(row.mcc ?? null))) ??
    (await of(lookUpShop([cleaned, row.counterparty], row.amount) ?? null));
  return known === categoryId ? { categoryId, version } : null;
}
