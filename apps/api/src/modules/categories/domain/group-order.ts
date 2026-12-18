import type { CategoryKind } from "./catalogue.ts";

/**
 * Order of the groups of a space (BUD-02@PoC FR 26, owner decision 2026-12-17): one order for the whole space, so
 * every member and every API that lists the budget's groups sees the same. «Поза планом» is not a stored group: it
 * is shown after every group, never renamed and never moved; a request that names it is refused.
 */

/** The id the client uses for «Поза планом» (it has no row); a request naming it is refused, except as the last item. */
export const OUTSIDE_PLAN_KEY = "outside-plan";

export interface OrderedGroup {
  readonly id: string;
  readonly kind: CategoryKind;
  readonly position: number;
}

export type GroupOrderProblem =
  /** The list is not every group of one type (duplicates, unknown ids, a partial list, two types). */
  | "invalid"
  /** «Переказ» and «Коригування» keep their place. */
  | "service"
  /** «Поза планом» is named before the end: nothing may stand after it. */
  | "outside-plan";

/**
 * The new positions for `requested` — the ids in the order the user wants, optionally ending with `OUTSIDE_PLAN_KEY`
 * (the client sends the order it shows; the last item changes nothing). The groups of that type take, in the new
 * order, the positions the same groups held before, so the groups of the other types stay where they are.
 */
export function reorderGroups(
  groups: readonly OrderedGroup[],
  requested: readonly string[],
): { readonly positions: ReadonlyMap<string, number> } | { readonly problem: GroupOrderProblem } {
  const outside = requested.indexOf(OUTSIDE_PLAN_KEY);
  if (outside !== -1 && (outside !== requested.length - 1 || requested.length === 1))
    return { problem: "outside-plan" };
  const ids = outside === -1 ? requested : requested.slice(0, -1);
  const byId = new Map(groups.map((g) => [g.id, g]));
  const named = ids.map((id) => byId.get(id));
  if (ids.length === 0 || new Set(ids).size !== ids.length || named.some((g) => g === undefined))
    return { problem: "invalid" };
  const chosen = named as OrderedGroup[];
  if (chosen.some((g) => g.kind === "service")) return { problem: "service" };
  const kind = chosen[0]!.kind;
  if (chosen.some((g) => g.kind !== kind) || chosen.length !== groups.filter((g) => g.kind === kind).length)
    return { problem: "invalid" };
  const slots = chosen.map((g) => g.position).sort((a, b) => a - b);
  // Two groups created at once may share a place: the new order needs distinct places, or the tie hides it.
  for (let i = 1; i < slots.length; i++) if (slots[i]! <= slots[i - 1]!) slots[i] = slots[i - 1]! + 1;
  return { positions: new Map(ids.map((id, i) => [id, slots[i]!])) };
}
