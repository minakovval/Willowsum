import type { ApiClient, operations, paths } from "@willowsum/api-contract";
import { type TransactionCategory } from "@willowsum/ui";
import { outcome, type Outcome } from "../auth/api.ts";
import { cardOf } from "../categories/look.ts";
import { BULK_MAX, POLL_MS, type BulkReport } from "./bulk.ts";
import { accountNames, failed, type Loaded, type TransactionItem } from "./list.ts";

/**
 * BUD-12@PoC b) (wave 2, row 121): what S-058 «До розбору» reads and writes on the merged server parts — the queue
 * (`GET /v1/transactions?filter=review.eq:queued&sort=date`, oldest first, row 24), «Підтвердити» and its «Відмінити»
 * (`/review/confirm`, `/review/reopen`), the merchant groups and their ids (#491), the category of a transaction,
 * «Часто для <мерчанта>» (`/v1/category-suggestions`), the rule of «Запам'ятати» (`/v1/category-rules`) and the bulk
 * actions of a group (`transactions.set-category`, `transactions.confirm-category`).
 */
type Json<T> = T extends { responses: { 200: { content: { "application/json": infer B } } } } ? B : never;
type GroupsAnswer = Json<operations["listTransactionReviewGroups"]>;
export type ReviewGroup = GroupsAnswer["items"][number];
type CategoryGroups =
  paths["/v1/categories"]["get"]["responses"]["200"]["content"]["application/json"]["groups"];
export type ReviewCategoryGroup = CategoryGroups[number];

/** A category as the queue shows it: its name and card, and the kind of its group. */
export interface ReviewCategory extends TransactionCategory {
  readonly id: string;
  readonly kind: "expense" | "income" | "service";
  readonly groupId: string;
  readonly hidden: boolean;
}

/** The category tree, flat by id, and the groups in their order (for the picker). */
export interface Categories {
  readonly byId: ReadonlyMap<string, ReviewCategory>;
  readonly groups: readonly ReviewCategoryGroup[];
}

export function categoriesOf(groups: CategoryGroups): Categories {
  const byId = new Map<string, ReviewCategory>();
  for (const g of groups)
    for (const c of g.categories)
      byId.set(c.id, {
        id: c.id,
        name: c.name,
        card: cardOf(c),
        kind: g.kind,
        groupId: g.id,
        hidden: c.hidden,
      });
  return { byId, groups };
}

/** One card of the mode «По одній»: the transaction, its category now (null — «Без категорії») and its account. */
export interface ReviewCard {
  readonly item: TransactionItem;
  readonly categoryId: string | null;
  readonly account: string | undefined;
  /** FR 7: the card was refreshed after a version conflict. */
  readonly changed?: boolean;
}

/** The groups of the mode «Мерчанти»: one page, the largest first; `truncated` — read from part of the queue. */
export interface ReviewGroups {
  readonly items: readonly ReviewGroup[];
  readonly count: number;
  readonly transactionCount: number;
  readonly truncated: boolean;
  /** FR 14: the transactions without a merchant — no group, shown as cards after the groups. */
  readonly ungrouped: GroupsAnswer["ungrouped"];
}

/** The first page of groups; `off` when grouping by merchant is switched off (the queue is then cards only). */
export async function loadGroups(api: ApiClient): Promise<Loaded<ReviewGroups>> {
  const o = await outcome(
    api.GET("/v1/transaction-review/merchant-groups", { params: { query: { page: "1", pageSize: "100" } } }),
  );
  if (!o.ok) return failed(o);
  const { items, count, transactionCount, truncated, ungrouped } = o.data;
  return { kind: "ready", data: { items, count, transactionCount, truncated, ungrouped } };
}

export async function loadCategories(api: ApiClient): Promise<Loaded<Categories>> {
  const o = await outcome(api.GET("/v1/categories"));
  return o.ok ? { kind: "ready", data: categoriesOf(o.data.groups) } : failed(o);
}

/** How many cards are read at once: the oldest of the queue (FR 2). */
export const CARD_PAGE = 25;

/** The oldest transactions of the queue with their categories and account names; `count` — the whole queue. */
export async function loadCards(api: ApiClient): Promise<Loaded<{ cards: ReviewCard[]; count: number }>> {
  const list = await outcome(
    api.GET("/v1/transactions", {
      params: {
        query: { page: "1", pageSize: String(CARD_PAGE) as "25", sort: "date", filter: ["review.eq:queued"] },
      },
    }),
  );
  if (!list.ok) return failed(list);
  const [names, ...categories] = await Promise.all([
    accountNames(api),
    ...list.data.items.map((t) => categoryOf(api, t.id)),
  ]);
  const cards: ReviewCard[] = [];
  for (const [i, item] of list.data.items.entries()) {
    const c = categories[i]!;
    // A card whose category cannot be read would wrongly offer «Без категорії»: the queue's error instead.
    if (!c.ok) return failed(c);
    cards.push({ item, categoryId: c.data, account: names.get(item.accountId) });
  }
  return { kind: "ready", data: { cards, count: list.data.count } };
}

/** FR 14: the transactions of the queue without a merchant (`ungrouped`), the oldest first, one card each. */
export async function loadUngroupedCards(
  api: ApiClient,
  count: number,
): Promise<Loaded<{ cards: ReviewCard[]; count: number }>> {
  const ids = await outcome(
    api.GET("/v1/transaction-review/ungrouped/transactions", { params: { query: { limit: CARD_PAGE } } }),
  );
  if (!ids.ok) return failed(ids);
  const [names, ...rows] = await Promise.all([
    accountNames(api),
    ...ids.data.items.map(async (id) => {
      const [tx, category] = await Promise.all([
        outcome(api.GET("/v1/transactions/{transactionId}", { params: { path: { transactionId: id } } })),
        categoryOf(api, id),
      ]);
      return { tx, category };
    }),
  ]);
  const cards: ReviewCard[] = [];
  for (const { tx, category } of rows) {
    if (!tx.ok) return failed(tx);
    if (!category.ok) return failed(category);
    const item = tx.data as TransactionItem;
    cards.push({ item, categoryId: category.data, account: names.get(item.accountId) });
  }
  return { kind: "ready", data: { cards, count } };
}

type ExplanationAnswer = Json<operations["getTransactionReviewGroupExplanation"]>;
export type GroupExplanation = ExplanationAnswer;

/** FR 14: «Чому <мерчант>» — where the name comes from and the group's distinct bank descriptions. */
export async function loadExplanation(api: ApiClient, groupId: string): Promise<Loaded<GroupExplanation>> {
  const o = await outcome(
    api.GET("/v1/transaction-review/merchant-groups/{groupId}/explanation", {
      params: { path: { groupId } },
    }),
  );
  return o.ok ? { kind: "ready", data: o.data } : failed(o);
}

/** FR 14: to how many transactions in the queue a rule «<мерчант> → <категорія>» applies (reviewed ones never count). */
export async function loadRulePreview(api: ApiClient, groupId: string): Promise<number | null> {
  const o = await outcome(
    api.GET("/v1/transaction-review/merchant-groups/{groupId}/rule-preview", {
      params: { path: { groupId } },
    }),
  );
  return o.ok ? o.data.count : null;
}

/** One transaction of an opened group: the row of its first 4 (or all, «Показати всі N») with its account. */
export interface GroupRow {
  readonly item: TransactionItem;
  readonly account: string | undefined;
}

/** FR 14: the first `limit` transactions of a group (all pages when `limit` is null), oldest id order of the API. */
export async function loadGroupRows(
  api: ApiClient,
  groupId: string,
  limit: number | null,
): Promise<Loaded<GroupRow[]>> {
  let ids: string[];
  if (limit === null) {
    const all = await groupIds(api, groupId);
    if (!all.ok) return failed(all);
    ids = all.data;
  } else {
    const first = await outcome(
      api.GET("/v1/transaction-review/merchant-groups/{groupId}/transactions", {
        params: { path: { groupId }, query: { limit } },
      }),
    );
    if (!first.ok) return failed(first);
    ids = first.data.items;
  }
  const [names, ...txs] = await Promise.all([
    accountNames(api),
    ...ids.map((id) =>
      outcome(api.GET("/v1/transactions/{transactionId}", { params: { path: { transactionId: id } } })),
    ),
  ]);
  const rows: GroupRow[] = [];
  for (const tx of txs) {
    if (!tx.ok) return failed(tx);
    const item = tx.data as TransactionItem;
    rows.push({ item, account: names.get(item.accountId) });
  }
  return { kind: "ready", data: rows };
}

/**
 * FR 14: the merchant the bank's description of a card without a merchant names — the shown merchant the API gives for
 * that text (`/v1/category-suggestions`); null when it gives none.
 */
export async function merchantFromDescription(api: ApiClient, description: string): Promise<string | null> {
  const text = description.trim();
  if (text === "" || text.length > 200 || /[\r\n]/.test(text)) return null;
  const o = await outcome(api.GET("/v1/category-suggestions", { params: { query: { counterparty: text } } }));
  return o.ok ? o.data.merchant : null;
}

async function categoryOf(api: ApiClient, id: string): Promise<Outcome<string | null>> {
  const o = await outcome(
    api.GET("/v1/transactions/{transactionId}/category", { params: { path: { transactionId: id } } }),
  );
  return o.ok ? { ok: true, data: o.data.categoryId } : o;
}

/** FR 7: the card again from the server, after «Підтвердити» was refused on a changed transaction. */
export async function reloadCard(api: ApiClient, card: ReviewCard): Promise<ReviewCard | null> {
  const [tx, category] = await Promise.all([
    outcome(
      api.GET("/v1/transactions/{transactionId}", { params: { path: { transactionId: card.item.id } } }),
    ),
    categoryOf(api, card.item.id),
  ]);
  if (!tx.ok || !category.ok) return null;
  return {
    item: tx.data as TransactionItem,
    categoryId: category.data,
    account: card.account,
    changed: true,
  };
}

/** FR 4: «Підтвердити» with the version and the category the card shows (FR 7). */
export const confirmCard = (api: ApiClient, item: TransactionItem, categoryId: string | null) =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/review/confirm", {
      params: { path: { transactionId: item.id } },
      body: { version: item.version, categoryId },
    }),
  );

/** FR 6: «Відмінити» of a confirmation — the transaction is back in the queue. */
export const reopenCard = (api: ApiClient, item: TransactionItem) =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/review/reopen", {
      params: { path: { transactionId: item.id } },
      body: { version: item.version },
    }),
  );

/** FR 4, FR 16: the pencil's category on one transaction (then confirmed). */
export const setCategory = (
  api: ApiClient,
  id: string,
  categoryId: string | null,
  /** BUD-14@poc FR 20: a manual change — the server makes the merchant's rule. «Відмінити» asks for none. */
  merchantRule?: "auto",
) =>
  outcome(
    api.PUT("/v1/transactions/{transactionId}/category", {
      params: { path: { transactionId: id } },
      body: { categoryId, ...(merchantRule ? { merchantRule } : {}) },
    }),
  );

/** BUD-14@poc FR 20: the same rule for a group of «До розбору», from the category its transaction just got. */
export const makeMerchantRule = (api: ApiClient, transactionId: string) =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/category-rule", {
      params: { path: { transactionId } },
      body: {},
    }),
  );

/** FR 16: «Часто для <мерчанта>» — the categories the space uses most with the group's description. */
export async function frequentFor(api: ApiClient, counterparty: string | null): Promise<string[]> {
  // FR 16: without a (accepted) merchant the first group is «Нещодавні», which the API gives for no counterparty.
  const o = await outcome(
    api.GET("/v1/category-suggestions", { params: { query: counterparty ? { counterparty } : {} } }),
  );
  return o.ok ? o.data.top.categoryIds : [];
}

/** The most ids of a group read for one «Підтвердити» (the bulk selection takes at most 5 000). */
const GROUP_IDS_MAX = 5000;

/** FR 14, FR 16: every id of a group, page by page (ARC-07, at most 100 a page). */
export async function groupIds(api: ApiClient, groupId: string): Promise<Outcome<string[]>> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const o = await outcome(
      api.GET("/v1/transaction-review/merchant-groups/{groupId}/transactions", {
        params: { path: { groupId }, query: { limit: 100, ...(cursor ? { cursor } : {}) } },
      }),
    );
    if (!o.ok) return o;
    ids.push(...o.data.items);
    cursor = o.data.nextCursor ?? undefined;
  } while (cursor && ids.length < GROUP_IDS_MAX);
  return { ok: true, data: ids };
}

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * One bulk action over `ids`, in parts of at most `BULK_MAX` records (DAT-03 FR 7), each awaited to its end: a part
 * that runs in the background is read every second until it is done. Fails at the first part that fails.
 */
export async function runBulk(
  api: ApiClient,
  action: "transactions.set-category" | "transactions.confirm-category",
  ids: readonly string[],
  params: Record<string, unknown>,
): Promise<Outcome<BulkReport[]>> {
  const reports: BulkReport[] = [];
  for (let at = 0; at < ids.length; at += BULK_MAX) {
    const part = ids.slice(at, at + BULK_MAX);
    const started = await outcome(
      api.POST("/v1/bulk-actions", {
        params: { header: { "Idempotency-Key": crypto.randomUUID() } },
        body: { action, selection: { kind: "ids", ids: part }, params },
      }),
    );
    if (!started.ok) return started;
    let report: BulkReport = started.data;
    while (report.status === "running") {
      await wait(POLL_MS);
      const read = await outcome(
        api.GET("/v1/bulk-actions/{actionId}", { params: { path: { actionId: report.id } } }),
      );
      if (!read.ok) return read;
      report = read.data;
    }
    reports.push(report);
  }
  return { ok: true, data: reports };
}

/** FR 6: the reports of a group's bulk actions that «Відмінити» can still undo — null when any of them cannot. */
export function undoableReports(reports: readonly BulkReport[]): { ids: string[]; until: number } | null {
  if (reports.length === 0 || reports.some((r) => !r.undo.available)) return null;
  const until = Math.min(
    ...reports.map((r) => (r.undo.until === null ? Infinity : Date.parse(r.undo.until))),
  );
  return { ids: reports.map((r) => r.id), until };
}

/**
 * FR 6, FR 14: «Відмінити» of a confirmed group — `POST /v1/bulk-actions/{id}/undo` for every action of it, the last
 * one first, so the transactions get their previous statuses and categories back. The first refusal ends the undo
 * (the deadline of the API passed: `BULK_UNDO_UNAVAILABLE`); `restored` counts what came back before it.
 */
export async function undoBulk(
  api: ApiClient,
  ids: readonly string[],
): Promise<{
  restored: number;
  /** How many actions were undone before the refusal, and the sum of their `undo.notRestored`. */
  undone: number;
  notRestored: number;
  failure: Exclude<Outcome<unknown>, { ok: true }> | null;
}> {
  let restored = 0;
  let undone = 0;
  let notRestored = 0;
  for (const actionId of [...ids].reverse()) {
    const o = await outcome(api.POST("/v1/bulk-actions/{actionId}/undo", { params: { path: { actionId } } }));
    if (!o.ok) return { restored, undone, notRestored, failure: o };
    undone += 1;
    notRestored += o.data.undo.notRestored;
    if (o.data.action === "transactions.confirm-category") restored += o.data.undo.restored;
  }
  return { restored, undone, notRestored, failure: null };
}

/** FR 14 «Запам'ятати: <мерчант> → <категорія>»: a rule for new transactions of the merchant. */
export const rememberRule = (api: ApiClient, merchant: string, categoryId: string) =>
  outcome(
    api.POST("/v1/category-rules", {
      body: { conditions: [{ field: "merchant", operator: "equals", value: merchant }], categoryId },
    }),
  );

export type { BulkReport };

/** FR 14, AC8: the rule run of «Запам'ятати: <мерчант> → <категорія>» — its answer has `confirmed` and `undo`. */
export type RuleRun = Json<operations["undoTransactionReviewRuleRun"]>;

/** `POST …/merchant-groups/{groupId}/remember`: the rule, the category and the confirmation of the whole group at once. */
export const rememberGroup = (api: ApiClient, groupId: string, categoryId: string) =>
  outcome(
    api.POST("/v1/transaction-review/merchant-groups/{groupId}/remember", {
      params: { path: { groupId } },
      body: { categoryId },
    }),
  );

/** FR 6, AC12: «Скасувати» of a run, within the 24 hours `undo.available` reports. */
export const undoRuleRun = (api: ApiClient, runId: string) =>
  outcome(
    api.POST("/v1/transaction-review/rule-runs/{runId}/undo", {
      params: { path: { runId } },
      body: {},
    }),
  );
