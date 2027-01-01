import { categoryIndex } from "../categories/look.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import {
  PAGE_SIZES,
  type PageSize,
  type TransactionCategory,
  type TransactionColumn,
  type TransactionSort,
} from "@willowsum/ui";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { useReviewWaiting } from "./reviewCount.ts";
import { isRefund, rowCategoryId } from "./rowCategory.ts";
import { filterParams, isTxFilters, NO_FILTERS, type FilterNames, type TxFilters } from "./filters.ts";

/**
 * FIN-03@PoC c), DAT-01@PoC — what S-046 «Транзакції» reads: one numbered page of `GET /v1/transactions` (the server
 * pages, sorts, searches and totals, FR 5, and gives each row its category), the category tree, the account names, and the numbers of
 * the tabs «До розбору · N» and «Пари · N».
 */
type ListAnswer = paths["/v1/transactions"]["get"]["responses"]["200"]["content"]["application/json"];
export type TransactionItem = ListAnswer["items"][number];
export type ListSummary = ListAnswer["summary"];
export type SummaryTotal = ListSummary["income"];
type Account =
  paths["/v1/accounts"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];
/** What the list keeps when the user leaves and comes back (DAT-01@PoC FR 7, AC1): page, size, sort, search, filters. */
export interface ListView {
  page: number;
  pageSize: PageSize;
  sort: TransactionSort;
  search: string;
  filters: TxFilters;
}

/** FIN-03@PoC FR 13: «Дата і час», the newest first. */
export const DEFAULT_SORT: TransactionSort = { column: "when", direction: "desc" };
export const DEFAULT_VIEW: ListView = {
  page: 1,
  pageSize: 25,
  sort: DEFAULT_SORT,
  search: "",
  filters: NO_FILTERS,
};

/** The columns the server sorts by (the whitelist of the list) and the field each one asks for. */
const SORT_FIELD: Partial<Record<TransactionColumn, string>> = {
  // FIN-03@PoC FR 13: the server sorts by the name and the amount the row SHOWS (shown name; the amount in the space's currency).
  merchant: "shownName",
  when: "date",
  amount: "baseAmount",
};
export const SORTABLE = Object.keys(SORT_FIELD) as TransactionColumn[];

/** The longest search the server accepts (`search.has`, 200 characters): the field takes no more. */
export const SEARCH_MAX_LENGTH = 200;

/**
 * A stored view as the list can send it (DAT-01@PoC FR 7): a page from 1, a size of the page-size choice, a sortable
 * column with its direction, a search the server accepts and filters of the right shape; anything else and the list
 * starts from `DEFAULT_VIEW`.
 */
export function isListView(value: unknown): value is ListView {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const sort = v.sort as Record<string, unknown> | null | undefined;
  return (
    Number.isSafeInteger(v.page) &&
    (v.page as number) >= 1 &&
    (PAGE_SIZES as readonly unknown[]).includes(v.pageSize) &&
    typeof sort === "object" &&
    sort !== null &&
    (SORTABLE as readonly unknown[]).includes(sort.column) &&
    (sort.direction === "asc" || sort.direction === "desc") &&
    typeof v.search === "string" &&
    v.search.length <= SEARCH_MAX_LENGTH &&
    isTxFilters(v.filters)
  );
}

/** A press on a header: the same column turns the direction, another one starts ascending (DAT-01@PoC FR 3). */
export function nextSort(sort: TransactionSort, column: TransactionColumn): TransactionSort {
  if (sort.column === column) return { column, direction: sort.direction === "asc" ? "desc" : "asc" };
  return { column, direction: "asc" };
}

export function sortParam(sort: TransactionSort): string {
  const field = SORT_FIELD[sort.column] ?? "date";
  return sort.direction === "desc" ? `-${field}` : field;
}

/** One row as the table shows it. `category` null — «Без категорії». */
export interface ListRow {
  readonly item: TransactionItem;
  readonly category: TransactionCategory | null;
  readonly account: string | undefined;
  /** An inflow in an expense category: the type reads «повернення» (FIN-03@PoC FR 13). */
  readonly refund: boolean;
  /** IMP-04@main-flows AC12: a side of an open «Можливий дубль» pair — found by the search or stored by an import. */
  readonly possibleDuplicate: boolean;
}

export interface ListPage {
  readonly rows: readonly ListRow[];
  readonly count: number;
  readonly summary: ListSummary;
  /** FIN-03@PoC FR 43: the typed search found nothing and these are the rows of this corrected query; else null. */
  readonly corrected: string | null;
  /** The typed search these rows answer; while the next page loads the field already holds another one. */
  readonly search: string;
}

export type Loaded<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: T }
  | { readonly kind: "off" }
  | { readonly kind: "error"; readonly supportId?: string; readonly tooMany?: boolean };

export function failed(o: Exclude<Outcome<unknown>, { ok: true }>): Loaded<never> {
  if (o.kind === "problem" && (o.problem.code === "NOT_FOUND" || o.problem.code === "MODULE_UNAVAILABLE"))
    return { kind: "off" };
  // FIN-03 FR 22: a category with more than 20 000 transactions is refused by the filter (422 LIMIT_REACHED).
  if (o.kind === "problem" && o.problem.code === "LIMIT_REACHED") return { kind: "error", tooMany: true };
  return o.kind === "problem" && o.supportId ? { kind: "error", supportId: o.supportId } : { kind: "error" };
}

/** «Поточний ··4417»: the name, then the masked last four characters when the account has a number. */
function accountLabel(a: Account): string {
  return a.number ? `${a.name} ··${a.number.last4}` : a.name;
}

const MAX_ACCOUNT_PAGES = 20;

export async function accountNames(api: ApiClient): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
    const o = await outcome(
      api.GET("/v1/accounts", {
        params: { query: { limit: 100, includeClosed: "true", ...(cursor ? { cursor } : {}) } },
      }),
    );
    // A list without names still works: the column shows «—» (the rows and the totals are what matters).
    if (!o.ok) return names;
    for (const a of o.data.items) names.set(a.id, accountLabel(a));
    cursor = o.data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return names;
}

/** The filter of the list as the server takes it: the search and the filters (also DAT-03 FR 1 «усі за фільтром»). */
export function listFilter(view: Pick<ListView, "search" | "filters">): string[] {
  const query = view.search.trim();
  return [...(query ? [`search.has:${query}`] : []), ...filterParams(view.filters)];
}

export async function loadPage(api: ApiClient, view: ListView): Promise<Loaded<ListPage>> {
  const read = (search: string) => {
    const filter = listFilter({ search, filters: view.filters });
    return outcome(
      api.GET("/v1/transactions", {
        params: {
          query: {
            page: String(view.page),
            pageSize: String(view.pageSize) as "25" | "50" | "100",
            sort: sortParam(view.sort),
            ...(filter.length > 0 ? { filter } : {}),
          },
        },
      }),
    );
  };
  let list = await read(view.search);
  if (!list.ok) return failed(list);
  // FIN-03@PoC FR 43: only a search that found nothing comes with a corrected query; its rows are asked for then.
  let corrected: string | null = null;
  const suggestion = list.data.correctedSearch;
  if (suggestion) {
    const again = await read(suggestion);
    if (!again.ok) return failed(again);
    if (again.data.count > 0) {
      list = again;
      corrected = suggestion;
    }
  }
  const items = list.data.items;
  // Each row carries its category id; the names come from the category tree.
  const [names, tree, pairs] = await Promise.all([
    accountNames(api),
    outcome(api.GET("/v1/categories")),
    // The mark is an extra: a failed read of the pairs leaves the rows without it, never the list in error.
    outcome(api.GET("/v1/duplicate-proposals")),
  ]);
  if (!tree.ok) return failed(tree);
  const index = categoryIndex(tree.data.groups);
  const doubtful = new Set(
    pairs.ok ? pairs.data.items.flatMap((p) => [p.first.transactionId, p.second.transactionId]) : [],
  );
  const rows: ListRow[] = items.map((item) => {
    const id = rowCategoryId(item);
    return {
      item,
      category: id ? (index.get(id) ?? null) : null,
      refund: isRefund(item, tree.data.groups),
      account: names.get(item.accountId),
      possibleDuplicate: doubtful.has(item.id),
    };
  });
  return {
    kind: "ready",
    data: { rows, count: list.data.count, summary: list.data.summary, corrected, search: view.search },
  };
}

/**
 * The page of the list for `view`; a new view keeps the shown page on screen (`refreshing`) until the next one is
 * there, so the pagination and the toolbar stay in place. A throw is the error state, never an endless «loading».
 */
export function useTransactionsPage(view: ListView): {
  state: Loaded<ListPage>;
  /** The search and filters the shown answer was read with (the totals are said for these, not for ones on the way). */
  asked: Pick<ListView, "search" | "filters">;
  refreshing: boolean;
  retry: () => void;
  /** Reads the page again keeping the shown one on screen (after a bulk action changed its records). */
  refresh: () => void;
} {
  const api = useAuthApi();
  const [attempt, setAttempt] = useState(0);
  const { page, pageSize, sort, search, filters } = view;
  // The answer remembers what it answers: while it is not the current view's, the next page is on its way.
  const key = JSON.stringify([page, pageSize, sort.column, sort.direction, search, filters, attempt]);
  const [answer, setAnswer] = useState<{
    key: string;
    asked: Pick<ListView, "search" | "filters">;
    state: Loaded<ListPage>;
  }>({ key: "", asked: { search, filters }, state: { kind: "loading" } });
  useEffect(() => {
    let live = true;
    const settle = (state: Loaded<ListPage>) => {
      if (live) setAnswer({ key, asked: { search, filters }, state });
    };
    loadPage(api, {
      page,
      pageSize,
      sort: { column: sort.column, direction: sort.direction },
      search,
      filters,
    }).then(settle, () => settle({ kind: "error" }));
    return () => {
      live = false;
    };
    // `key` carries the view's parts and the attempt.
  }, [api, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => {
    setAnswer((a) => ({ ...a, key: "", state: { kind: "loading" } }));
    setAttempt((n) => n + 1);
  }, []);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  return { state: answer.state, asked: answer.asked, refreshing: answer.key !== key, retry, refresh };
}

/** The numbers of the tabs: `null` until read or when the read failed — the tab then shows its name only. */
export function useTabCounts(): { review: number | null; pairs: number | null } {
  const api = useAuthApi();
  // BUD-12@PoC FR 2: the same number as on «Транзакції» of the side menu, changed by the actions of the queue.
  const review = useReviewWaiting(false);
  const [pairs, setPairs] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/transfer-proposals")).then((o) => {
      if (live && o.ok) setPairs(o.data.count);
    });
    return () => {
      live = false;
    };
  }, [api]);
  return { review, pairs };
}

/** A value of a filter row: an id and the name the row, the chip and the drop-down show. */
export interface FilterChoice {
  readonly value: string;
  readonly label: string;
}

/**
 * The values of «Рахунки» and «Теги» (FIN-03@PoC FR 22) and the names of the chosen ones; read once per list. A
 * failed read leaves the row with no values to choose (the chips of a link still show «—» for the name).
 */
export function useFilterChoices(): {
  accounts: readonly FilterChoice[];
  tags: readonly FilterChoice[];
  categories: readonly FilterChoice[];
  names: FilterNames;
} {
  const api = useAuthApi();
  const [accounts, setAccounts] = useState<readonly FilterChoice[]>([]);
  const [tags, setTags] = useState<readonly FilterChoice[]>([]);
  const [categories, setCategories] = useState<readonly FilterChoice[]>([]);
  useEffect(() => {
    let live = true;
    void accountNames(api).then((names) => {
      if (live) setAccounts([...names].map(([value, label]) => ({ value, label })));
    });
    void outcome(api.GET("/v1/transaction-tags")).then((o) => {
      if (live && o.ok) setTags(o.data.items.map((tag) => ({ value: tag.id, label: tag.name })));
    });
    // «Категорії»: the named categories of the tree, hidden ones too (their old transactions stay in the list).
    void outcome(api.GET("/v1/categories")).then((o) => {
      if (live && o.ok)
        setCategories(
          o.data.groups.flatMap((g) => g.categories.map((c) => ({ value: c.id, label: c.name }))),
        );
    });
    return () => {
      live = false;
    };
  }, [api]);
  const names = useMemo(
    () => ({
      accounts: new Map(accounts.map((a) => [a.value, a.label])),
      tags: new Map(tags.map((tag) => [tag.value, tag.label])),
      categories: new Map(categories.map((c) => [c.value, c.label])),
    }),
    [accounts, tags, categories],
  );
  return { accounts, tags, categories, names };
}
