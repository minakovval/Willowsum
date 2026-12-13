import {
  categoriesInUse,
  categoryValues,
  groupValues,
  type CategoriesDeps,
  type CategoriesTx,
  type CategoryUsage,
  type Caller,
} from "./categories.ts";

/**
 * IMP-16@main-flows FR 3 (G4): «Скасувати імпорт» removes the categories (and the groups) the import made when nothing
 * holds them any more; the one something holds stays, with the reason the dialog shows. A category is held by a
 * transaction (or a split part, a fee category of a pair) outside what the rollback takes, by a category rule, by a
 * regular payment, by a limit or «План» cell of the budget, or by a category merged into it. A system category is never
 * removed. `ignoring` — the transactions the rollback is about to take (lower-case ids), for the dialog before it runs.
 * Idempotent: a category that is gone is `gone`, never an error. One transaction of this module, the tree locked, one
 * audit entry `delete` for each row removed.
 */
export interface ImportedCategory {
  readonly categoryId: string;
  readonly groupId: string;
  /** The import made the group too: it goes when no category is left in it. */
  readonly groupMade: boolean;
}

export type CategoryKeepReason = "transactions" | "rule" | "recurring" | "budget" | "merged" | "system";

export type ImportedCategoryOutcome =
  | { readonly categoryId: string; readonly outcome: "removed" | "gone" }
  | {
      readonly categoryId: string;
      readonly outcome: "kept";
      readonly reasons: readonly CategoryKeepReason[];
    };

export interface ImportedGroupOutcome {
  readonly groupId: string;
  readonly outcome: "removed" | "gone" | "kept";
}

export interface ImportedCategoriesResult {
  readonly categories: readonly ImportedCategoryOutcome[];
  readonly groups: readonly ImportedGroupOutcome[];
}

export async function removeImportedCategories(
  deps: CategoriesDeps,
  usage: readonly CategoryUsage[],
  tx: CategoriesTx,
  caller: Caller,
  items: readonly ImportedCategory[],
  options: { readonly dryRun: boolean; readonly ignoring?: ReadonlySet<string> },
): Promise<ImportedCategoriesResult> {
  const { householdId } = caller;
  if (!options.dryRun) await tx.lockTree(householdId);
  const lock = !options.dryRun;
  const stored = new Map<string, NonNullable<Awaited<ReturnType<CategoriesTx["category"]>>>>();
  // In the order of the ids, so two cancellations never lock rows the other way round.
  for (const item of [...items].sort((a, b) => (a.categoryId < b.categoryId ? -1 : 1))) {
    const row = await tx.category(householdId, item.categoryId, lock);
    if (row && row.state !== "retired") stored.set(item.categoryId, row);
  }
  const custom = [...stored.values()].filter((c) => c.systemKey === null).map((c) => c.id);
  const held = await categoriesInUse(usage, tx, householdId, custom, options.ignoring);
  const merged = custom.length === 0 ? new Set<string>() : await tx.mergeTargets(householdId, custom);
  const limits = usage.find((u) => u.limits)?.limits;
  const budget = limits && custom.length > 0 ? await limits.held(householdId, custom) : new Set<string>();

  const categories: ImportedCategoryOutcome[] = [];
  for (const item of items) {
    const row = stored.get(item.categoryId);
    if (!row) {
      categories.push({ categoryId: item.categoryId, outcome: "gone" });
      continue;
    }
    const reasons: CategoryKeepReason[] = [];
    if (row.systemKey !== null) reasons.push("system");
    else {
      if (held.has(row.id)) reasons.push("transactions");
      const holds = await Promise.all(
        usage.map((u): Promise<{ rules?: number; recurringPayments?: number }> =>
          u.holds ? u.holds(householdId, row.id) : Promise.resolve({}),
        ),
      );
      if (holds.some((h) => (h.rules ?? 0) > 0)) reasons.push("rule");
      if (holds.some((h) => (h.recurringPayments ?? 0) > 0)) reasons.push("recurring");
      if (budget.has(row.id)) reasons.push("budget");
      if (merged.has(row.id)) reasons.push("merged");
    }
    if (reasons.length > 0) {
      categories.push({ categoryId: row.id, outcome: "kept", reasons });
      continue;
    }
    if (!options.dryRun) {
      await tx.deleteCategory(householdId, row.id);
      await deps.audit.changed(
        householdId,
        caller,
        { type: "categories.category", id: row.id },
        "delete",
        categoryValues(row),
        null,
      );
    }
    categories.push({ categoryId: row.id, outcome: "removed" });
  }

  // A group the import made goes when no category is left in it (a dry run counts the ones it would remove).
  const groups: ImportedGroupOutcome[] = [];
  const removed = new Set(categories.flatMap((c) => (c.outcome === "removed" ? [c.categoryId] : [])));
  const leftIn = options.dryRun
    ? (await tx.categories(householdId, { withRetired: true })).filter((c) => !removed.has(c.id))
    : [];
  for (const groupId of [...new Set(items.filter((i) => i.groupMade).map((i) => i.groupId))].sort()) {
    const group = await tx.group(householdId, groupId, lock);
    if (!group || group.systemKey !== null) {
      groups.push({ groupId, outcome: "gone" });
    } else if (options.dryRun) {
      groups.push({ groupId, outcome: leftIn.some((c) => c.groupId === groupId) ? "kept" : "removed" });
    } else if (await tx.deleteEmptyGroup(householdId, groupId)) {
      await deps.audit.changed(
        householdId,
        caller,
        { type: "categories.group", id: groupId },
        "delete",
        groupValues(group),
        null,
      );
      groups.push({ groupId, outcome: "removed" });
    } else groups.push({ groupId, outcome: "kept" });
  }
  return { categories, groups };
}
