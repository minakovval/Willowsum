import type { CreatedAccounts, CreatedCategories, DoubtfulProposals, SpaceAccounts } from "./doneApi.ts";
import type { FollowUp } from "./resultApi.ts";

/**
 * IMP-08@main-flows FR 14 (G17): the pure part of the step «Готово» — the figures of the four tiles and the items of
 * «Лишилось вирішити». Whole-number counts only; no money is added up.
 */

export type SpaceAccount = SpaceAccounts[number];

/** An account of this import with the figures of the space's list (a closed or hidden one is not in it: it is left out). */
export interface MadeAccount {
  readonly id: string;
  readonly account: SpaceAccount;
  /** The file's name for the account: what the import called it. */
  readonly fileName: string;
}

export const madeAccounts = (created: CreatedAccounts, space: SpaceAccounts): MadeAccount[] => {
  const byId = new Map(space.map((a) => [a.id, a]));
  return created.flatMap((c) => {
    const account = byId.get(c.accountId);
    return account ? [{ id: c.accountId, account, fileName: c.account }] : [];
  });
};

/** Categories this import made: how many, and how many of them started a new group (`groupMade`, counted once per group). */
export const categoryFigures = (created: CreatedCategories): { categories: number; newGroups: number } => ({
  categories: created.length,
  newGroups: new Set(created.filter((c) => c.groupMade).map((c) => c.groupId)).size,
});

/**
 * The pairs of transfers left to confirm (the batch's proposals) and the merges the apply stored as doubtful
 * (`reason`). The two are different lists: a doubtful merge is not one of the proposed transfers.
 */
export const pairFigures = (
  followUp: FollowUp,
  proposals: DoubtfulProposals | null,
): { toConfirm: number; more: boolean; doubtful: number } => ({
  toConfirm: followUp.transferProposals.count,
  more: followUp.transferProposals.more,
  doubtful: proposals ? proposals.items.filter((i) => i.reason !== undefined).length : 0,
});

/** The items of the list in the recommended order (IMP-08@main-flows FR 14; «Правила з історії» first, BUD-21@main-flows FR 8; «Рядки, які не імпортовано», IMP-14@main-flows AC1, last as in FR 14); an item is in the list while it has a count. */
export const ITEM_ORDER = ["history", "pairs", "doubtful", "balances", "uncategorized", "errors"] as const;
export type ItemId = (typeof ITEM_ORDER)[number];
export type ItemCounts = Readonly<Record<ItemId, number>>;

/**
 * «Рядки, які не імпортовано» asks nothing: the apply refuses a batch while a row with an error is neither fixed nor
 * skipped, so on «Готово» every such row was skipped by the person. It is shown as done and is never one of those left.
 */
export type OpenItemId = Exclude<ItemId, "errors">;
export const isOpenable = (id: ItemId): id is OpenItemId => id !== "errors";

/**
 * Items the import gave: with a count now, or seen with one earlier on this visit (then they are «вирішено»).
 * `categorizing`: «Без категорії» is listed as `waiting` — neither done nor one for the person yet.
 */
export function listedItems(
  counts: ItemCounts,
  seen: ReadonlySet<ItemId>,
  categorizing = 0,
): { id: ItemId; done: boolean; waiting: boolean }[] {
  const waits = (id: ItemId) => id === "uncategorized" && categorizing > 0;
  return ITEM_ORDER.filter((id) => counts[id] > 0 || seen.has(id) || waits(id)).map((id) => ({
    id,
    done: !waits(id) && (!isOpenable(id) || counts[id] === 0),
    waiting: waits(id),
  }));
}

/** The items that still wait for the person, in the order of the list. */
export const openItems = (counts: ItemCounts): OpenItemId[] =>
  ITEM_ORDER.filter(isOpenable).filter((id) => counts[id] > 0);

/** How many items are left (the banner on «Транзакції» shows while this is above zero). */
export const itemsLeft = (counts: ItemCounts): number => openItems(counts).length;
