import {
  groupReviewQueue,
  normalizeDescription,
  suggestGroupCategory,
  type GroupSuggestion,
  type Merchant,
  type ReviewGroup,
  type UngroupedQueue,
} from "../domain/index.ts";
import { shownMerchants, type MerchantsTx, type TransactionTextsPort } from "./merchants.ts";

/**
 * BUD-12@PoC FR 14–16 (server part): «До розбору» in the mode «Мерчанти». Module transactions counts and sums the queue
 * in SQL by the merchant stored on the transaction (row D4) and currency; here those slices become one group per shown
 * merchant (BUD-14 FR 1, FR 3), the
 * page's groups get their suggested category from module categorization (its port, wired in main.ts: categorization
 * depends on this module, not the other way), and a group's transaction ids are paged for the bulk actions that
 * confirm the group or change its category (FR 14, FR 16).
 */

/** Module categorization's categories of transactions (`TransactionCategories`): an absent id has none. */
export interface TransactionCategoriesPort {
  categoriesOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/**
 * At most this many merchant × currency slices of the queue are grouped, and at most this many transactions of a
 * page's groups are read for their suggested category — as the scan of the rules' «Показати» (BUD-14 FR 7). Beyond it
 * the answer says `truncated`.
 */
export const REVIEW_SCAN_MAX = 20_000;

export interface ReviewGroupsPage {
  readonly items: readonly (ReviewGroup & { readonly suggestion: GroupSuggestion })[];
  /** How many groups. */
  readonly count: number;
  /** FR 15: how many transactions the queue has (the progress counts transactions, not groups). */
  readonly transactionCount: number;
  /** FR 14: the queued transactions without a merchant — no group, shown after the groups as single cards. */
  readonly ungrouped: UngroupedQueue;
  readonly truncated: boolean;
}

async function groupsOf(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
): Promise<{
  readonly groups: ReviewGroup[];
  readonly ungrouped: UngroupedQueue;
  readonly truncated: boolean;
}> {
  const { slices, more } = await texts.reviewQueueSlices(householdId, REVIEW_SCAN_MAX);
  const samples = slices.flatMap((s) => (s.sample === null ? [] : [s.sample]));
  // A description seen for the first time has its merchant born, as on every read of merchants (GET /v1/merchants).
  const shown: ReadonlyMap<string, Merchant> = await shownMerchants(tx, householdId, samples);
  return { ...groupReviewQueue(slices, shown), truncated: more };
}

/** FR 14: one page of the groups, the largest first, each with its suggested category. */
export async function reviewGroups(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  categories: TransactionCategoriesPort,
  householdId: string,
  page: { readonly page: number; readonly pageSize: number },
): Promise<ReviewGroupsPage> {
  const { groups, ungrouped, truncated } = await groupsOf(tx, texts, householdId);
  const items = groups.slice((page.page - 1) * page.pageSize, page.page * page.pageSize);
  const groupOf = new Map<string, string>();
  for (const g of items) for (const k of g.merchantKeys) groupOf.set(k, g.key);
  const members = new Map<string, string[]>(items.map((g) => [g.key, []]));
  let scanTruncated = false;
  if (items.length > 0) {
    const byMerchant = await texts.reviewQueueMembers(householdId, {
      merchantKeys: [...groupOf.keys()],
      none: false,
      after: null,
      limit: REVIEW_SCAN_MAX,
    });
    scanTruncated = byMerchant.more;
    for (const m of byMerchant.items)
      if (m.merchantKey !== null) members.get(groupOf.get(m.merchantKey) ?? "")?.push(m.id);
  }
  const all = [...members.values()].flat();
  const categoryOf =
    all.length === 0 ? new Map<string, string>() : await categories.categoriesOf(householdId, all);
  return {
    items: items.map((g) => ({
      ...g,
      suggestion: suggestGroupCategory((members.get(g.key) ?? []).map((id) => categoryOf.get(id) ?? null)),
    })),
    count: groups.length,
    ungrouped,
    transactionCount: groups.reduce((n, g) => n + g.count, 0) + ungrouped.count,
    truncated: truncated || scanTruncated,
  };
}

/**
 * FR 14, FR 16: the ids of a group's queued transactions, by id after `after`, at most `limit` — what «Підтвердити» of
 * the group and the pencil «Змінити категорію» select for their bulk actions. `groupKey` is a merchant shown in the
 * mode (one that joined another is no group: null).
 */
export async function reviewGroupIds(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
  groupKey: string,
  page: { readonly after: string | null; readonly limit: number },
): Promise<{ readonly ids: readonly string[]; readonly next: string | null } | null> {
  const found = await findGroup(tx, texts, householdId, groupKey);
  if (found === null) return null;
  if (found.group === null) return { ids: [], next: null };
  const { items, more } = await texts.reviewQueueMembers(householdId, {
    merchantKeys: found.group.merchantKeys,
    none: false,
    after: page.after,
    limit: page.limit,
  });
  const ids = items.map((m) => m.id);
  return { ids, next: more ? ids[ids.length - 1]! : null };
}

/**
 * BUD-12 FR 14: the ids of the queued transactions without a merchant, by id after `after`, at most `limit` — the
 * single cards shown after the groups.
 */
export async function reviewUngroupedIds(
  texts: TransactionTextsPort,
  householdId: string,
  page: { readonly after: string | null; readonly limit: number },
): Promise<{ readonly ids: readonly string[]; readonly next: string | null }> {
  const { items, more } = await texts.reviewQueueMembers(householdId, {
    merchantKeys: [],
    none: true,
    after: page.after,
    limit: page.limit,
  });
  const ids = items.map((m) => m.id);
  return { ids, next: more ? ids[ids.length - 1]! : null };
}

/** The group `groupKey` of the queue: null — no such group (a merchant that joined another, or not the space's). */
async function findGroup(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
  groupKey: string,
): Promise<{ readonly group: ReviewGroup | null } | null> {
  const merchant = (await tx.byIds(householdId, [groupKey])).get(groupKey);
  if (!merchant || merchant.mergedInto !== null) return null;
  const { groups } = await groupsOf(tx, texts, householdId);
  return { group: groups.find((g) => g.key === groupKey) ?? null };
}

/**
 * Where the name of a group «Чому <мерчант>» comes from: `merchant_merge` — the merchant others were joined into by «Об'єднати
 * з…» (BUD-14 FR 3); `merchant_rename` — the user renamed the merchant (its name is not the one its descriptions give);
 * else the text it was cleaned from: the bank's original description (`bank_description`) or the counterparty
 * (`counterparty`).
 */
export type NameSource = "bank_description" | "counterparty" | "merchant_rename" | "merchant_merge";

export interface ReviewGroupText {
  /** A distinct original description of the group's queued transactions. */
  readonly text: string;
  readonly count: number;
  /** Where the name is in the text (code units, `end` excluded) — the highlighted match; null — none found. */
  readonly match: { readonly start: number; readonly end: number } | null;
}

export interface ReviewGroupExplanation {
  readonly nameSource: NameSource;
  readonly texts: readonly ReviewGroupText[];
  /** There are more distinct descriptions than the list holds. */
  readonly moreTexts: boolean;
}

/** The span of `name` in `text`, ignoring case; null — it is not written there as is (cleaning changed it). */
function matchOf(text: string, name: string): { start: number; end: number } | null {
  if (name === "") return null;
  const start = text.toLocaleLowerCase("uk").indexOf(name.toLocaleLowerCase("uk"));
  // Lower-casing may change the length of a text (rare); then no match is shown rather than a wrong one.
  if (start < 0 || text.toLocaleLowerCase("uk").length !== text.length) return null;
  return { start, end: start + name.length };
}

/**
 * BUD-12 FR 14 «Чому <мерчант>»: the source of the group's name and all the distinct original descriptions of its queued
 * transactions with how many each has. Null — no such group; a group with nothing in the queue — empty texts.
 */
export async function reviewGroupExplanation(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
  groupKey: string,
): Promise<ReviewGroupExplanation | null> {
  const found = await findGroup(tx, texts, householdId, groupKey);
  if (found === null) return null;
  if (found.group === null) return { nameSource: "bank_description", texts: [], moreTexts: false };
  const { group } = found;
  const listed = await texts.reviewQueueTexts(householdId, {
    merchantKeys: group.merchantKeys,
    none: false,
  });
  const merchant = group.merchant;
  const named = (text: string) => normalizeDescription(text);
  let nameSource: NameSource;
  if (group.merchantKeys.some((k) => k !== merchant.key)) nameSource = "merchant_merge";
  else if (!listed.texts.some((t) => named(t.text)?.name === merchant.name)) nameSource = "merchant_rename";
  else {
    const bySource = new Map<string, number>();
    for (const t of listed.texts) bySource.set(t.source, (bySource.get(t.source) ?? 0) + t.count);
    nameSource =
      (bySource.get("counterparty") ?? 0) > (bySource.get("bank_description") ?? 0)
        ? "counterparty"
        : "bank_description";
  }
  return {
    nameSource,
    texts: listed.texts.map((t) => ({
      text: t.text,
      count: t.count,
      match: matchOf(t.text, merchant.name) ?? matchOf(t.text, named(t.text)?.name ?? ""),
    })),
    moreTexts: listed.more,
  };
}

/**
 * BUD-12 FR 14: how many queued transactions «Запам'ятати: <мерчант> → <категорія>» will confirm at once — all those of
 * the group in the queue; a transaction already reviewed is never counted. Null — no such group.
 */
export async function reviewGroupRuleCount(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
  groupKey: string,
): Promise<number | null> {
  const found = await findGroup(tx, texts, householdId, groupKey);
  return found === null ? null : (found.group?.count ?? 0);
}

/**
 * BUD-12 FR 14 (part 2): what «Запам'ятати: <мерчант> → <категорія>» needs of a group: the merchant's shown name (the
 * condition «Мерчант дорівнює» of the rule) and the stored merchant keys of its queued transactions (none — the group has
 * nothing in the queue; the rule is still made). Null — no such group (a merchant that joined another, or not the space's).
 */
export async function reviewGroupTarget(
  tx: MerchantsTx,
  texts: TransactionTextsPort,
  householdId: string,
  groupKey: string,
): Promise<{ readonly name: string; readonly merchantKeys: readonly string[] } | null> {
  const merchant = (await tx.byIds(householdId, [groupKey])).get(groupKey);
  if (!merchant || merchant.mergedInto !== null) return null;
  const { groups } = await groupsOf(tx, texts, householdId);
  const group = groups.find((g) => g.key === groupKey);
  return { name: merchant.name, merchantKeys: group?.merchantKeys ?? [] };
}
