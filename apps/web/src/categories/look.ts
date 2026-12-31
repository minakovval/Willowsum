import type { CategoryCard, TransactionCategory } from "@willowsum/ui";

/**
 * BUD-01@PoC FR 10: the one source of a category's colour and icon — its card, as «Категорії» draws it. Every list,
 * form and chart takes them from here; none derives a colour from the place of the group in the list.
 */
type Category = CategoryCard & { readonly id: string; readonly name: string };

export const cardOf = (c: CategoryCard): CategoryCard => ({
  color: c.color,
  icon: c.icon,
  iconTone: c.iconTone,
});

/** The category tree flat by id, as a chip shows it: the name and the card. */
export function categoryIndex(
  groups: readonly { readonly categories: readonly Category[] }[],
): Map<string, TransactionCategory> {
  const out = new Map<string, TransactionCategory>();
  for (const g of groups) for (const c of g.categories) out.set(c.id, { name: c.name, card: cardOf(c) });
  return out;
}
