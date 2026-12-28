import type { Money } from "./money.ts";

/**
 * The one rule of «чим є сума: дохід, витрата чи нічого» (BUD-08@poc FR 8, FR 9; BUD-02@poc FR 12; BUD-05@poc FR 10;
 * owner decision 2026-12-27): «Грошовий потік», the budget and «Подушка безпеки» count by it. It is here because a
 * module's domain may import nothing of another module (ADR-0001), only this kernel.
 */

/** A category as the rule reads it (module categories): its kind, and where a merged one went. */
export interface FlowCategory {
  readonly kind: "expense" | "income" | "service";
  readonly state: string;
  readonly mergedInto: string | null;
}

/** A merged («retired») category counts in the one it went to (BUD-01 FR 8); at most a few hops; null — none. */
export function resolveMergedCategory<C extends FlowCategory>(
  categories: ReadonlyMap<string, C>,
  id: string | null,
): C | null {
  let c = id === null ? undefined : categories.get(id);
  for (let i = 0; c && c.state === "retired" && i < 8; i++)
    c = c.mergedInto ? categories.get(c.mergedInto) : undefined;
  return c && c.state !== "retired" ? c : null;
}

export type Flow = "income" | "spending" | "none";

/**
 * What a signed amount is, by its category and the category in use it counts in (null — «Без категорії»):
 * - a service category («Переказ», «Коригування») — nothing;
 * - an income category, or `asIncome` (FIN-03@PoC FR 8, a transfer's gain), — income: inflows less outflows;
 * - an expense category — spending: outflows less refunds;
 * - no category — an outflow is spending, an inflow is nothing.
 */
export function flowOf<C extends FlowCategory>(
  categories: ReadonlyMap<string, C>,
  categoryId: string | null,
  amount: Money,
  asIncome = false,
): { readonly flow: Flow; readonly category: C | null } {
  const category = resolveMergedCategory(categories, categoryId);
  if (category === null) return { flow: amount.isNegative() ? "spending" : "none", category };
  if (category.kind === "service") return { flow: "none", category };
  return { flow: category.kind === "income" || asIncome ? "income" : "spending", category };
}
