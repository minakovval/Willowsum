/**
 * «Власний порядок» (FIN-12@accounts FR 3, AC1): the order the user drags the accounts of one group into, kept on the
 * server so every device shows the same. Pure rules, no I/O.
 *
 * A request names every account of the group (the list's `includeClosed=true`, hidden accounts too) in the new order,
 * positions 1…n. Lead decision (2026-12-04; owner did not approve): the whole group, not a move of one account, so a
 * request built on a list that is out of date (an account added or merged since) is refused and never mixes two
 * orders; two reorders at once are applied one after the other and the later one stands whole.
 */

/** The largest group one request reorders (lead decision 2026-12-04; a space has tens of accounts). */
export const ORDER_ACCOUNTS_MAX = 500;

export interface OrderedAccount {
  readonly id: string;
  /** The stored position in its group, 1-based; null for an account never ordered (it follows the ordered ones). */
  readonly position: number | null;
}

export interface PositionChange {
  readonly id: string;
  readonly before: number | null;
  readonly after: number;
}

export type OrderPlan =
  /** A repeated id, or an id that is not an account of the group in this space (unknown, merged, another group or space). */
  | { readonly kind: "invalid"; readonly issue: "duplicate" | "not_in_group" }
  /** The request misses an account the group has now: it was built on a list that is out of date. */
  | { readonly kind: "stale" }
  /** The positions that change; empty when the order is the stored one. */
  | { readonly kind: "plan"; readonly changes: readonly PositionChange[] };

/**
 * The plan of one reorder. Ids compare in lower case (a uuid may be spelled in either case; the store writes lower).
 * `group` is the group as stored, in its current order.
 */
export function orderPlan(group: readonly OrderedAccount[], requested: readonly string[]): OrderPlan {
  const ids = requested.map((id) => id.toLowerCase());
  if (new Set(ids).size !== ids.length) return { kind: "invalid", issue: "duplicate" };
  const stored = new Map(group.map((a) => [a.id.toLowerCase(), a]));
  if (ids.some((id) => !stored.has(id))) return { kind: "invalid", issue: "not_in_group" };
  if (ids.length !== stored.size) return { kind: "stale" };
  const changes = ids.flatMap((id, i): PositionChange[] => {
    const before = stored.get(id)!.position;
    return before === i + 1 ? [] : [{ id, before, after: i + 1 }];
  });
  return { kind: "plan", changes };
}
