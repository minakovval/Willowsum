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
