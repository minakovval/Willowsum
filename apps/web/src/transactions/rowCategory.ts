/**
 * FIN-03@PoC FR 23, BUD-13@PoC FR 8: the category a row of a list of transactions shows — the list «Транзакції» and the
 * card of an account. A split by categories shows its first part, whatever category the transaction itself kept; a
 * split over months has one category in all its shares.
 */
export function rowCategoryId(item: {
  readonly categoryId: string | null;
  readonly split: { readonly parts: readonly { readonly categoryId: string }[] } | null;
}): string | null {
  return item.split?.parts[0]?.categoryId ?? item.categoryId;
}

/**
 * FIN-03@PoC FR 13, BUD-01@PoC FR 26: an inflow in an expense category is a refund of a purchase and is called so, not
 * «дохід». A label only: the record stays an inflow (`type: "income"`) in every sum.
 */
export function isRefund(
  item: {
    readonly type: string;
    readonly categoryId: string | null;
    readonly split: Parameters<typeof rowCategoryId>[0]["split"];
  },
  groups: readonly { readonly kind: string; readonly categories: readonly { readonly id: string }[] }[],
): boolean {
  const id = rowCategoryId(item);
  return (
    item.type === "income" &&
    groups.some((g) => g.kind === "expense" && g.categories.some((c) => c.id === id))
  );
}
