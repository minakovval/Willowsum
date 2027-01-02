import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { formatDate, I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import { ReviewQueue } from "./ReviewQueue.tsx";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import {
  fakeApi,
  plain,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetTracked } from "./bulk.ts";
import { resetReviewCount } from "./reviewCount.ts";
import { findLoadError } from "../testing/findError.ts";

/**
 * BUD-12@poc b) (wave 2, row 121): S-058 «До розбору» — the tab of «Транзакції» (canvas PocMoneyReview,
 * PocMoneyReviewDone; texts PocMoneyReviewTexts) on the merged server parts (row 24 and #491). The fake API answers as
 * the server does. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const CAFE = "00000000-0000-4000-8000-0000000000c1";
const HOME = "00000000-0000-4000-8000-0000000000c2";
const FOOD = "00000000-0000-4000-8000-0000000000c3";
const FUEL = "00000000-0000-4000-8000-0000000000c4";
const RULE = "00000000-0000-4000-8000-0000000000e1";
const txId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
/** An accessible name with its numbers kept with their words by no-break spaces. */
const nm = (text: string) =>
  new RegExp(`^${text.replace(/[.*+?^${"$"}{}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s")}$`);

type Tx = ReturnType<typeof tx>;
function tx(n: number, counterparty: string, amount: string, over: Record<string, unknown> = {}) {
  return {
    id: txId(n),
    accountId: ACC,
    amount: eur(amount),
    type: "expense",
    date: `2026-10-${String(n).padStart(2, "0")}`,
    counterparty,
    description: null,
    status: "posted",
    source: "import",
    hidden: false,
    split: null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: [],
    review: "queued",
    version: 1,
    recordedAt: "2026-10-30T09:14:00Z",
    ...over,
  };
}

const category = (id: string, name: string, groupId: string) => ({
  id,
  groupId,
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "budget",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Щоденне",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [category(CAFE, "Кафе і ресторани", "g1"), category(FOOD, "Продукти", "g1")],
  },
  {
    id: "g2",
    systemKey: null,
    kind: "expense",
    name: "Дім і транспорт",
    renamed: false,
    tone: colors["chart-cat-2"].light,
    categories: [category(HOME, "Дім", "g2"), category(FUEL, "Пальне", "g2")],
  },
];

function group(id: string, name: string, count: number, amount: string, over: Record<string, unknown> = {}) {
  return {
    id,
    count,
    counterparty: name.toUpperCase(),
    merchant: {
      id: `00000000-0000-4000-8000-0000000d${id.length.toString().padStart(4, "0")}`,
      initials: name[0]!,
      intermediary: false,
      name,
    },
    mixedCategories: false,
    oldest: "2026-10-01",
    suggestedCategoryId: null,
    totals: [eur(amount)],
    ...over,
  };
}

type Handlers = Record<string, Reply | ((call: Call, url: URL) => Reply | Promise<Reply>)>;

/**
 * A space whose queue holds `queue` (the cards, oldest first) and `groups` (the mode «Мерчанти»); `extra` — more of
 * the queue than the cards (103 in AC8). Confirming removes from the queue; reopening puts back.
 */
function space({
  queue,
  groups,
  extra = 0,
  truncated = false,
  ungrouped = [],
  sum = null,
  over = {},
  uncategorised = [],
}: {
  queue: Tx[];
  groups: ReturnType<typeof group>[];
  extra?: number;
  truncated?: boolean;
  /** E-3: the ids of the transactions without a merchant (`ungrouped`). */
  ungrouped?: string[];
  /** FR 15: `unreviewed.total` of `GET /v1/transaction-review`. */
  sum?: { amount: string; currency: string } | null;
  over?: Handlers;
  /** BUD-01@poc AC25: the ids of the transactions without a category. */
  uncategorised?: string[];
}) {
  const cats = new Map<string, string | null>(
    queue.map((t) => [t.id, uncategorised.includes(t.id) ? null : CAFE]),
  );
  const state = { queue: [...queue], extra, groups: [...groups], lists: [] as URLSearchParams[] };
  const left = () => state.queue.length + state.extra;
  const h: Handlers = {
    "GET /v1/transactions": (_call, url) => {
      state.lists.push(url.searchParams);
      const filter = url.searchParams.getAll("filter");
      const items = filter.includes("review.eq:queued") ? state.queue : queue;
      return {
        status: 200,
        body: {
          items,
          page: 1,
          pageSize: 25,
          count: filter.includes("review.eq:queued") ? left() : items.length,
          from: 1,
          to: items.length,
          summary: {
            currency: "EUR",
            income: {
              total: null,
              converted: false,
              approximate: false,
              nearestRateCount: 0,
              partial: false,
              noRateCount: 0,
            },
            expense: {
              total: null,
              converted: false,
              approximate: false,
              nearestRateCount: 0,
              partial: false,
              noRateCount: 0,
            },
            difference: {
              total: null,
              converted: false,
              approximate: false,
              nearestRateCount: 0,
              partial: false,
              noRateCount: 0,
            },
          },
        },
      };
    },
    "GET /v1/accounts": {
      status: 200,
      body: { items: [{ id: ACC, name: "Поточний", number: { last4: "4417" } }], nextCursor: null },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/transaction-review": () => ({
      status: 200,
      body: {
        count: left(),
        unreviewed: {
          approximate: false,
          converted: sum !== null,
          currency: "EUR",
          nearestRateCount: 0,
          noRateCount: 0,
          partial: false,
          rateSources: [],
          total: sum,
        },
      },
    }),
    "GET /v1/transaction-review/ungrouped/transactions": () => ({
      status: 200,
      body: { items: ungrouped, nextCursor: null },
    }),
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review/merchant-groups": () => ({
      status: 200,
      body: {
        count: state.groups.length,
        items: state.groups,
        page: 1,
        pageSize: 100,
        transactionCount: left() - ungrouped.length,
        truncated,
        ungrouped: {
          count: ungrouped.length,
          totals: ungrouped.length ? [eur("-100.00")] : [],
        },
      },
    }),
    "GET /v1/category-suggestions": {
      status: 200,
      body: {
        merchant: null,
        suggestion: null,
        top: { kind: "frequent", merchant: null, categoryIds: [FUEL] },
        merchants: [],
      },
    },
    ...over,
  };
  // The opened group: its explanation, the rule's count and its transactions (the queue's own, by the merchant).
  for (const g of groups) {
    const own = () => queue.filter((q) => q.counterparty === g.merchant.name).map((q) => q.id);
    h[`GET /v1/transaction-review/merchant-groups/${g.id}/explanation`] = {
      status: 200,
      body: {
        moreTexts: false,
        nameSource: "bank_description",
        texts: [
          {
            text: `${g.merchant.name} VALENCIA`,
            count: g.count,
            match: { start: 0, end: g.merchant.name.length },
          },
        ],
      },
    };
    h[`GET /v1/transaction-review/merchant-groups/${g.id}/rule-preview`] = {
      status: 200,
      body: { count: g.count },
    };
    h[`GET /v1/transaction-review/merchant-groups/${g.id}/transactions`] = (_c, url) => ({
      status: 200,
      body: { items: own().slice(0, Number(url.searchParams.get("limit") ?? 100)), nextCursor: null },
    });
  }
  for (const t of queue) {
    h[`GET /v1/transactions/${t.id}/category`] = () => ({
      status: 200,
      body: { transactionId: t.id, categoryId: cats.get(t.id) ?? null, source: "manual" },
    });
    h[`PUT /v1/transactions/${t.id}/category`] = (call) => {
      const id = (call.body as { categoryId: string | null }).categoryId;
      cats.set(t.id, id);
      return { status: 200, body: { transactionId: t.id, categoryId: id, source: "manual" } };
    };
    h[`POST /v1/transactions/${t.id}/review/confirm`] = (call) => {
      const at = state.queue.findIndex((q) => q.id === t.id);
      const current = state.queue[at]!;
      state.queue.splice(at, 1);
      const body = call.body as { version: number };
      return { status: 200, body: { ...current, version: body.version + 1, review: "confirmed" } };
    };
    h[`POST /v1/transactions/${t.id}/review/reopen`] = (call) => {
      const body = call.body as { version: number };
      const back = { ...t, version: body.version + 1, review: "queued" };
      state.queue.unshift(back);
      return { status: 200, body: back };
    };
    if (!(`GET /v1/transactions/${t.id}` in h)) h[`GET /v1/transactions/${t.id}`] = { status: 200, body: t };
  }
  for (const [k, v] of Object.entries(over)) h[k] = v;
  const api = fakeApi(h);
  return { api, state, cats };
}

const posts = (api: ReturnType<typeof fakeApi>, path: string) =>
  api.calls.filter((c) => c.method === "POST" && c.path === path);
const progress = () => plain(document.querySelector(".ws-progress-text")?.textContent);
const card = () => screen.getByRole("region", { name: /^(Starbucks|Amazon|Shell|Uber)$/ });
const open = (api: ReturnType<typeof fakeApi>) => renderAt("#/money/transactions/review", api.client);

/** The 12 of AC1: Starbucks first (the oldest), then Amazon, then ten more of two merchants. */
function twelve() {
  return [
    tx(1, "Starbucks", "-6.40"),
    tx(2, "Amazon", "-84.99"),
    ...Array.from({ length: 10 }, (_, i) => tx(i + 3, i % 2 ? "Shell" : "Uber", "-10.00")),
  ];
}
const groupsOfTwelve = () => [
  group("g-shell", "Shell", 5, "-50.00", { suggestedCategoryId: FUEL }),
  group("g-uber", "Uber", 5, "-50.00"),
  group("g-star", "Starbucks", 1, "-6.40", { suggestedCategoryId: CAFE }),
  group("g-amzn", "Amazon", 1, "-84.99", { suggestedCategoryId: HOME }),
];

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetTracked();
  resetReviewCount();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BUD-12@poc b): «До розбору» (S-058)", () => {
  it("BUD-12@poc AC1: the switch «По одній» opens the cards — merchant, amount, date, account and suggested category; progress «0 з 12 · лишилось 12» (FLW-35@poc FR 2)", async () => {
    const { api, state } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    expect(screen.getByRole("tab", { name: nm("До розбору · 12") }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(progress()).toBe("0 з 12 · лишилось 12");
    act(() => one.click());
    const c = await screen.findByRole("region", { name: "Starbucks" });
    expect(plain(c.textContent)).toContain("−6,40 €");
    expect(c.textContent).toContain(formatDate("uk", "2026-10-01"));
    expect(c.textContent).toContain("Поточний ··4417");
    expect(within(c).getByText("Кафе і ресторани")).toBeTruthy();
    expect(within(c).getByText("Запропонована категорія")).toBeTruthy();
    expect(progress()).toBe("0 з 12 · лишилось 12");
    // FR 2: the queue is read oldest first, from the queued transactions only.
    const query = state.lists.at(-1)!;
    expect(query.get("sort")).toBe("date");
    expect(query.getAll("filter")).toEqual(["review.eq:queued"]);
  });

  it("BUD-12@poc FR 2: no button «Розібрати» in the progress row — the switch «Мерчанти / По одній» is the only way to change the mode", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    await screen.findByRole("radio", { name: "По одній" });
    expect(screen.queryByRole("button", { name: "Розібрати" })).toBeNull();
    expect(document.querySelector(".review-head")!.querySelectorAll("button")).toHaveLength(0);
  });
  it("BUD-01@poc AC13 (the queue): the card's category is its icon on a coloured circle, the same chip as in the list", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    const c = await screen.findByRole("region", { name: "Starbucks" });
    const chip = within(c).getByText("Кафе і ресторани").closest(".ws-tx-category")!;
    expect(chip.querySelector(".ws-tx-category-dot")!.getAttribute("data-tone")).toBeTruthy();
    expect(chip.querySelector(".ws-tx-category-dot svg")).not.toBeNull();
    expect(chip.classList.contains("ws-tx-category-none")).toBe(false);
  });

  it("BUD-12@poc AC2: «Підтвердити» confirms with the card's version and category; «До розбору · 11», the next card, and «Відмінити» in a toast (FLW-35@poc FR 3, AC1)", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    expect(screen.queryByRole("status", { name: /Категорію підтверджено/ })).toBeNull();
    expect(within(card()).getByRole("button", { name: "Пропустити" })).toBeTruthy();
    expect(within(card()).getByRole("button", { name: "Змінити категорію" })).toBeTruthy();
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    await screen.findByRole("region", { name: "Amazon" });
    const [confirm] = posts(api, `/v1/transactions/${txId(1)}/review/confirm`);
    expect(confirm!.body).toEqual({ version: 1, categoryId: CAFE });
    await screen.findByRole("tab", { name: nm("До розбору · 11") });
    await waitFor(() =>
      expect(screen.getByRole("link", { name: nm("Транзакції, 11 до розбору") })).toBeTruthy(),
    );
    const toast = document.querySelector(".ws-toast")!;
    expect(toast.textContent).toContain("Категорію підтверджено");
    expect(within(toast as HTMLElement).getByRole("button", { name: "Відмінити" })).toBeTruthy();
    expect(progress()).toBe("1 з 12 · лишилось 11");
  });

  it("BUD-12@poc AC3: «Пропустити» moves the card to the end without a change; «Відмінити» returns the last card only (FLW-35@poc FR 3, AC2, AC3)", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    await screen.findByRole("region", { name: "Amazon" });
    const before = api.calls.length;
    act(() => within(card()).getByRole("button", { name: "Пропустити" }).click());
    // FR 5: nothing goes to the server; the next card is shown.
    expect(api.calls.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    expect(screen.queryByRole("region", { name: "Amazon" })).toBeNull();
    expect(document.querySelector(".ws-toast")!.textContent).toContain("Транзакцію пропущено");
    // FR 6: one toast at a time; «Відмінити» undoes the skip only, not the confirmation before it.
    expect(document.querySelectorAll(".ws-toast")).toHaveLength(1);
    act(() =>
      within(document.querySelector<HTMLElement>(".ws-toast")!)
        .getByRole("button", { name: "Відмінити" })
        .click(),
    );
    await screen.findByRole("region", { name: "Amazon" });
    expect(posts(api, `/v1/transactions/${txId(1)}/review/reopen`)).toHaveLength(0);
    expect(document.querySelector(".ws-toast")).toBeNull();
  });

  it("BUD-12@poc FR 6: «Відмінити» after «Підтвердити» returns the card to the queue with its previous status (FLW-35@poc FR 3)", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    await screen.findByRole("tab", { name: nm("До розбору · 11") });
    await act(async () =>
      within(document.querySelector<HTMLElement>(".ws-toast")!)
        .getByRole("button", { name: "Відмінити" })
        .click(),
    );
    await screen.findByRole("region", { name: "Starbucks" });
    const [reopen] = posts(api, `/v1/transactions/${txId(1)}/review/reopen`);
    expect(reopen!.body).toEqual({ version: 2 });
    await screen.findByRole("tab", { name: nm("До розбору · 12") });
    expect(progress()).toBe("0 з 12 · лишилось 12");
  });

  it("BUD-12@poc AC5: «Підтвердити» on a card changed in another window is refused; the card shows the data now and «Транзакцію змінено, перевірте ще раз»", async () => {
    const shell = tx(1, "Shell", "-52.10");
    const { api } = space({
      queue: [shell, tx(2, "Amazon", "-84.99")],
      groups: [group("g-shell", "Shell", 1, "-52.10"), group("g-amzn", "Amazon", 1, "-84.99")],
      over: {
        [`POST /v1/transactions/${shell.id}/review/confirm`]: {
          status: 409,
          body: {
            type: "about:blank",
            title: "Conflict",
            status: 409,
            code: "VERSION_CONFLICT",
            supportId: SUPPORT_ID,
            currentVersion: 2,
            currentCategoryId: CAFE,
          },
        },
        [`GET /v1/transactions/${shell.id}`]: {
          status: 200,
          body: { ...shell, amount: eur("-55.10"), version: 2 },
        },
      },
    });
    open(api);
    await screen.findByRole("region", { name: "Shell" });
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    await waitFor(() =>
      expect(within(card()).getByRole("alert").textContent).toBe("Транзакцію змінено, перевірте ще раз"),
    );
    expect(plain(card().textContent)).toContain("−55,10 €");
    expect(screen.getByRole("tab", { name: nm("До розбору · 2") })).toBeTruthy();
  });

  it("BUD-12@poc FR 4, DS-01@poc AC11: the pencil «Змінити категорію» (tooltip with its name, no text link) changes the category and confirms it (FLW-35@poc FR 3)", async () => {
    const { api, cats } = space({
      queue: [tx(1, "Starbucks", "-6.40"), tx(2, "Amazon", "-84.99")],
      groups: [group("g-star", "Starbucks", 1, "-6.40"), group("g-amzn", "Amazon", 1, "-84.99")],
    });
    open(api);
    await screen.findByRole("region", { name: "Starbucks" });
    const pencil = within(card()).getByRole("button", { name: "Змінити категорію" });
    expect(pencil.textContent).toBe("");
    fireEvent.focus(pencil);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Змінити категорію");
    act(() => pencil.click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    await act(async () => within(dialog).getByRole("option", { name: "Продукти" }).click());
    await screen.findByRole("region", { name: "Amazon" });
    expect(cats.get(txId(1))).toBe(FOOD);
    const [confirm] = posts(api, `/v1/transactions/${txId(1)}/review/confirm`);
    expect(confirm!.body).toEqual({ version: 1, categoryId: FOOD });
    expect(document.querySelector(".ws-toast")!.textContent).toContain("Категорію змінено і підтверджено");
  });

  it("BUD-12@poc FR 16: the picker has search, «Часто для <мерчанта>» first, the categories by group and «Нова категорія» last", async () => {
    const { api } = space({
      queue: [tx(1, "Shell", "-52.10"), tx(2, "Amazon", "-84.99")],
      groups: [group("g-shell", "Shell", 1, "-52.10"), group("g-amzn", "Amazon", 1, "-84.99")],
    });
    open(api);
    await screen.findByRole("region", { name: "Shell" });
    act(() => within(card()).getByRole("button", { name: "Змінити категорію" }).click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    await waitFor(() => expect(api.calls.some((c) => c.path === "/v1/category-suggestions")).toBe(true));
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    expect(within(dialog).getByRole("combobox", { name: "Знайти категорію" })).toBeTruthy();
    const groups = within(dialog).getAllByRole("group");
    expect(groups[0]!.textContent).toContain("Часто для «Shell»");
    await waitFor(() => expect(within(groups[0]!).getByRole("option", { name: "Пальне" })).toBeTruthy());
    expect(within(dialog).getByRole("group", { name: "Щоденне" })).toBeTruthy();
    expect(within(dialog).getByRole("group", { name: "Дім і транспорт" })).toBeTruthy();
    const all = within(dialog).getAllByRole("option");
    expect(all[all.length - 1]!.textContent).toContain("Нова категорія");
  });

  it("GRID-02@poc FR 4, AC1: the progress «K з N · лишилось M» is always shown above the table of groups; the switch «Мерчанти / По одній» stands in the progress row (FLW-35@poc FR 2)", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const queue = await screen.findByRole("region", { name: "Черга" });
    const review = document.querySelector(".review")!;
    const [head, groups] = [...review.children];
    expect(head!.classList.contains("review-head")).toBe(true);
    expect(groups).toBe(queue);
    expect(head!.querySelector(".ws-progress")).not.toBeNull();
    expect(head!.querySelector(".review-mode")).not.toBeNull();
    expect(progress()).toBe("0 з 12 · лишилось 12");
    // The narrow form is a container rule, the last of the review block (the card form below 520 px).
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "transactions.css"),
      "utf8",
    ).replace(/\s+/g, " ");
    const tail = css.slice(css.indexOf(".review-done-icon"));
    expect(tail).toContain("@container (width < 32.5rem) { .review-group-columns { display: none; }");
    // «По одній»: the progress stays.
    act(() => screen.getByRole("radio", { name: "По одній" }).click());
    await screen.findByRole("region", { name: "Starbucks" });
    expect(progress()).toBe("0 з 12 · лишилось 12");
  });
  it("BUD-12@poc FR 14: «Мерчанти» by default when a merchant has more than one transaction; each group is a row with its name, count, category, sum and «Підтвердити N»; the switch is a radio group (FLW-35@poc FR 2)", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    const groups = await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
    const rows = within(groups).getAllByRole("listitem");
    expect(rows.map((r) => plain(r.querySelector(".review-group-row")!.textContent))).toEqual([
      "SShell5 транзакційПальне−50,00 €Підтвердити 5",
      // BUD-01@poc AC25: no plain «Підтвердити» without a category.
      "UUber5 транзакційБез категорії−50,00 €Лишити 5 без категоріїОбрати категорію для 5",
      "SStarbucks1 транзакціяКафе і ресторани−6,40 €Підтвердити 1",
      "AAmazon1 транзакціяДім−84,99 €Підтвердити 1",
    ]);
    const radios = within(screen.getByRole("group", { name: "Показати" })).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).checked)).toEqual([true, false]);
    // No group is open until one is chosen; the headers of the table are there.
    expect(groups.querySelector("[data-open]")).toBeNull();
    expect(document.querySelector(".review-group-columns")!.textContent).toBe(
      "Отримувач / платникКатегоріяСума",
    );
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
  });
  it("BUD-12@poc FR 14: the toggle button of a group row carries aria-expanded — false while closed, true once opened, false again after it is closed", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(api);
    await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
    const toggle = () => screen.getByRole("button", { name: /^(Розгорнути|Згорнути) групу «Shell»$/ });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    act(() => toggle().click());
    await waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("true"));
    act(() => toggle().click());
    await waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("false"));
  });

  it("BUD-12@poc FR 14: a queue of single transactions opens one by one", async () => {
    const { api } = space({
      queue: [tx(1, "Starbucks", "-6.40"), tx(2, "Amazon", "-84.99")],
      groups: [group("g-star", "Starbucks", 1, "-6.40"), group("g-amzn", "Amazon", 1, "-84.99")],
    });
    open(api);
    await screen.findByRole("region", { name: "Starbucks" });
    expect((screen.getByRole("radio", { name: "По одній" }) as HTMLInputElement).checked).toBe(true);
  });

  describe("BUD-12@poc FR 14, FR 16, AC11: no group «Без мерчанта»", () => {
    /** Two Shell transactions (a group) and five without a merchant: the server reports those five as `ungrouped`. */
    const shellAndFive = () => {
      const none = [10, 11, 12, 13, 14].map((n) =>
        tx(n, null as unknown as string, "-20.00", n === 10 ? { description: "PAYPAL *STEAMGAMES" } : {}),
      );
      const queue = [tx(1, "Shell", "-25.00"), tx(2, "Shell", "-25.00"), ...none];
      return space({
        queue,
        groups: [group("g-shell", "Shell", 2, "-50.00")],
        ungrouped: none.map((t) => t.id),
        over: {
          "GET /v1/category-suggestions": (_c, url) => ({
            status: 200,
            body: {
              merchant: url.searchParams.get("counterparty") === "PAYPAL *STEAMGAMES" ? "Steamgames" : null,
              suggestion: null,
              top: { kind: "recent", merchant: null, categoryIds: [FUEL] },
              merchants: [],
              truncated: false,
            },
          }),
        },
      });
    };

    it("BUD-12@poc FR 14: «Мерчанти» lists no group «Без мерчанта» and no «Запам'ятати» for it; the 5 follow the groups as cards one by one", async () => {
      const { api } = shellAndFive();
      open(api);
      const groups = await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
      expect(
        within(groups)
          .getAllByRole("listitem")
          .map((r) => plain(r.querySelector(".review-group-row")!.textContent)),
      ).toEqual(["SShell2 транзакціїБез категорії−50,00 €Лишити 2 без категоріїОбрати категорію для 2"]);
      expect(screen.queryByRole("heading", { name: /^Без отримувача \/ платника · 5/ })).toBeNull();
      // The list header counts the merchant groups' transactions only (2), not the 5 without a merchant.
      expect(plain(document.querySelector(".review-group-list-head")!.textContent)).toContain(
        "за отримувачами / платниками · 2 транзакції",
      );
      // The 5 as one card at a time, after the groups: the first (the oldest) is shown.
      const one = await screen.findByRole("region", { name: "Без отримувача / платника" });
      expect(screen.getByText("Без отримувача / платника: 5 транзакцій. Розбір по одній.")).toBeTruthy();
      expect(within(one).getByText("PAYPAL *STEAMGAMES")).toBeTruthy();
      expect(screen.queryByRole("button", { name: nm("Підтвердити 5") })).toBeNull();
      expect(screen.queryByRole("checkbox", { name: /Запам/ })).toBeNull();
      // The cards come from `GET /v1/transaction-review/ungrouped/transactions`, never from a group of the list.
      expect(api.calls.some((c) => c.path === "/v1/transaction-review/ungrouped/transactions")).toBe(true);
    });

    it("BUD-12@poc AC11: the card with the bank's text «PAYPAL *STEAMGAMES» offers the merchant from it; «Підтвердити» confirms only this transaction, the other 4 stay, no rule", async () => {
      const { api, state } = shellAndFive();
      open(api);
      const one = await screen.findByRole("region", { name: "Без отримувача / платника" });
      await waitFor(() => expect(within(one).getByText("Отримувач / платник з опису банку:")).toBeTruthy());
      expect(within(one).getByText("Steamgames")).toBeTruthy();
      await act(async () => within(one).getByRole("button", { name: "Підтвердити" }).click());
      await waitFor(() => expect(posts(api, `/v1/transactions/${txId(10)}/review/confirm`)).toHaveLength(1));
      expect(posts(api, "/v1/category-rules")).toHaveLength(0);
      expect(posts(api, "/v1/bulk-actions")).toHaveLength(0);
      expect(state.queue.filter((q) => q.id !== txId(1) && q.id !== txId(2)).map((q) => q.id)).toEqual(
        [11, 12, 13, 14].map(txId),
      );
      await waitFor(() => expect(progress()).toBe("1 з 7 · лишилось 6"));
      // The next card has no text and so no suggestion.
      const next = await screen.findByRole("region", { name: "Без отримувача / платника" });
      expect(within(next).queryByText("Отримувач / платник з опису банку:")).toBeNull();
    });

    it("BUD-12@poc FR 16: the picker of a card with a suggested merchant starts with «Часто для <мерчанта>», without one — «Нещодавні»; no «Прийняти»", async () => {
      const { api } = shellAndFive();
      open(api);
      const one = await screen.findByRole("region", { name: "Без отримувача / платника" });
      await waitFor(() => expect(within(one).getByText("Steamgames", { exact: true })).toBeTruthy());
      expect(within(one).queryByRole("button", { name: "Прийняти" })).toBeNull();
      act(() => within(one).getByRole("button", { name: "Змінити категорію" }).click());
      const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
      act(() =>
        within(dialog)
          .getByRole("button", { name: /^Категорія/ })
          .click(),
      );
      expect(within(dialog).getAllByRole("group")[0]!.textContent).toContain("Часто для «Steamgames»");
    });
  });

  it("BUD-12@poc AC8: «Підтвердити» on the opened group confirms its 18 without a «Запам'ятати» checkbox (the button is its own path); «18 з 103 · лишилось 85» (FLW-34@poc FR 2, AC6)", async () => {
    const silpo = Array.from({ length: 18 }, (_, i) => txId(500 + i));
    const confirmBodies: unknown[] = [];
    const { api, state } = space({
      queue: [],
      extra: 103,
      groups: [
        group("g-silpo", "Сільпо", 18, "-312.40", { suggestedCategoryId: FOOD }),
        group("g-other", "Нова пошта", 85, "-21.30"),
      ],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/transactions": (_c, url) => {
          const cursor = url.searchParams.get("cursor");
          return {
            status: 200,
            body: cursor
              ? { items: silpo.slice(10), nextCursor: null }
              : { items: silpo.slice(0, 10), nextCursor: "c2" },
          };
        },
        "POST /v1/category-rules": { status: 201, body: { id: RULE } },
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string; selection: { ids: string[] } };
          confirmBodies.push(body);
          state.extra -= body.selection.ids.length;
          state.groups = state.groups.slice(1);
          return {
            status: 201,
            body: {
              id: "a1",
              action: body.action,
              background: false,
              status: "completed",
              count: 18,
              processed: 18,
              changed: 18,
              skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
              skippedRecords: [],
              undo: { available: true, until: "2026-11-18T12:00:00Z", restored: 0, notRestored: 0 },
              createdAt: "2026-11-17T12:00:00Z",
              endedAt: "2026-11-17T12:00:00Z",
            },
          };
        },
      },
    });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 18") });
    expect(progress()).toBe("0 з 103 · лишилось 103");
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Сільпо»" }).click());
    await screen.findByRole("button", { name: "Запам’ятати й підтвердити групу" });
    expect(screen.queryByRole("checkbox", { name: /^Запам/ })).toBeNull();
    await act(async () => screen.getByRole("button", { name: nm("Підтвердити 18") }).click());
    await waitFor(() => expect(progress()).toBe("18 з 103 · лишилось 85"));
    expect(posts(api, "/v1/category-rules")).toHaveLength(0);
    // One action: the group's own category stays (no «Змінити категорію» first).
    expect(confirmBodies).toEqual([
      { action: "transactions.confirm-category", selection: { kind: "ids", ids: silpo }, params: {} },
    ]);
    expect(plain(document.querySelector(".ws-toast")!.textContent)).toContain(
      "Категорію підтверджено для 18 транзакцій",
    );
    await screen.findByRole("tab", { name: nm("До розбору · 85") });
  });

  it("BUD-12@poc AC10: in a group of «Shell» of 4 the pencil with «Пальне» from the search sets and confirms «Пальне» for all 4", async () => {
    const shell = [1, 2, 3, 4].map((n) => txId(600 + n));
    const actions: { action: string; ids: string[]; params: unknown }[] = [];
    const { api } = space({
      queue: [],
      extra: 5,
      groups: [
        group("g-shell", "Shell", 4, "-208.40", { suggestedCategoryId: CAFE }),
        group("g-x", "Uber", 1, "-1.00"),
      ],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-shell/transactions": {
          status: 200,
          body: { items: shell, nextCursor: null },
        },
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string; selection: { ids: string[] }; params: unknown };
          actions.push({ action: body.action, ids: body.selection.ids, params: body.params });
          return {
            status: 201,
            body: {
              id: `a${actions.length}`,
              action: body.action,
              background: false,
              status: "completed",
              count: 4,
              processed: 4,
              changed: 4,
              skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
              skippedRecords: [],
              undo: { available: true, until: "2026-11-18T12:00:00Z", restored: 0, notRestored: 0 },
              createdAt: "2026-11-17T12:00:00Z",
              endedAt: "2026-11-17T12:00:00Z",
            },
          };
        },
      },
    });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 4") });
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Shell»" }).click());
    act(() => screen.getByRole("button", { name: "Змінити категорію" }).click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Знайти категорію" }), {
      target: { value: "Паль" },
    });
    await act(async () => within(dialog).getAllByRole("option", { name: "Пальне" })[0]!.click());
    await waitFor(() => expect(actions).toHaveLength(2));
    expect(actions).toEqual([
      { action: "transactions.set-category", ids: shell, params: { categoryId: FUEL } },
      { action: "transactions.confirm-category", ids: shell, params: {} },
    ]);
  });

  it("BUD-12@poc FR 14: with a transaction switched off «Запам'ятати» creates the rule for the category its label shows, also when the pencil confirms the group with another one", async () => {
    const four = [1, 2, 3, 4].map((n) => tx(n, "Shell", "-52.10"));
    const { api } = space({
      queue: four,
      extra: 1,
      groups: [
        group("g-shell", "Shell", 4, "-208.40", { suggestedCategoryId: FOOD }),
        group("g-x", "Uber", 1, "-1.00"),
      ],
      over: {
        "POST /v1/category-rules": { status: 201, body: { id: RULE } },
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string };
          return {
            status: 201,
            body: {
              id: "a1",
              action: body.action,
              background: false,
              status: "completed",
              count: 4,
              processed: 4,
              changed: 4,
              skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
              skippedRecords: [],
              undo: { available: true, until: "2026-11-18T12:00:00Z", restored: 0, notRestored: 0 },
              createdAt: "2026-11-17T12:00:00Z",
              endedAt: "2026-11-17T12:00:00Z",
            },
          };
        },
      },
    });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 4") });
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Shell»" }).click());
    // The checkbox shows only with an exclusion (owner 2026-12-11): switch the first transaction off.
    const [first] = await screen.findAllByRole("checkbox", {
      name: /^Підтвердити разом з групою: /,
      checked: true,
    });
    act(() => first!.click());
    act(() => screen.getByRole("checkbox", { name: "Запам’ятати: Shell → Продукти" }).click());
    act(() => screen.getByRole("button", { name: "Змінити категорію" }).click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Знайти категорію" }), {
      target: { value: "Паль" },
    });
    await act(async () => within(dialog).getAllByRole("option", { name: "Пальне" })[0]!.click());
    await waitFor(() => expect(posts(api, "/v1/category-rules")).toHaveLength(1));
    expect(posts(api, "/v1/category-rules")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "equals", value: "Shell" }],
      categoryId: FOOD,
    });
  });

  it("BUD-12@poc FR 14: a group with different categories gets its suggestion on all of them before it is confirmed", async () => {
    const ids = [txId(701), txId(702)];
    const actions: string[] = [];
    const { api } = space({
      queue: [],
      extra: 2,
      groups: [group("g-mix", "Rozetka", 2, "-188.00", { suggestedCategoryId: HOME, mixedCategories: true })],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-mix/transactions": {
          status: 200,
          body: { items: ids, nextCursor: null },
        },
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string };
          actions.push(body.action);
          return {
            status: 201,
            body: {
              id: "a1",
              action: body.action,
              background: false,
              status: "completed",
              count: 2,
              processed: 2,
              changed: 2,
              skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
              skippedRecords: [],
              undo: { available: true, until: "2026-11-18T12:00:00Z", restored: 0, notRestored: 0 },
              createdAt: "2026-11-17T12:00:00Z",
              endedAt: "2026-11-17T12:00:00Z",
            },
          };
        },
      },
    });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 2") });
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Rozetka»" }).click());
    await screen.findByText(
      "У групі різні категорії або є транзакції без категорії: «Підтвердити» призначить усім «Дім».",
    );
    await act(async () => screen.getByRole("button", { name: nm("Підтвердити 2") }).click());
    await waitFor(() =>
      expect(actions).toEqual(["transactions.set-category", "transactions.confirm-category"]),
    );
  });

  it("BUD-12@poc FR 14: on a page read from part of the queue (`truncated`) a group offers no «Підтвердити» and no pencil", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      truncated: true,
    });
    open(api);
    await screen.findByRole("button", { name: "Розгорнути групу «Shell»" });
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Shell»" }).click());
    expect(screen.getByText("Групу показано не повністю. Розберіть її по одній.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Підтвердити/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Змінити категорію" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Запам/ })).toBeNull();
  });

  it("BUD-12@poc FR 15: progress counts transactions, not groups", async () => {
    const { api } = space({
      queue: [],
      extra: 103,
      groups: [
        group("g-silpo", "Сільпо", 18, "-312.40", { suggestedCategoryId: FOOD }),
        group("g-other", "Нова пошта", 85, "-21.30"),
      ],
    });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 18") });
    const bar = screen.getByRole("progressbar", { name: "Розібрано" });
    expect(bar.getAttribute("aria-valuemax")).toBe("103");
    expect(progress()).toBe("0 з 103 · лишилось 103");
    expect(plain(screen.getByText(/за отримувачами \/ платниками/).textContent)).toBe(
      "за отримувачами / платниками · 103 транзакції",
    );
  });

  it("BUD-12@poc FR 13: an empty queue shows «Усе розібрано» with «До транзакцій» (FLW-35@poc FR 5, AC5, CMP-23@poc AC3)", async () => {
    const { api } = space({ queue: [], groups: [] });
    open(api);
    const done = await screen.findByRole("heading", { name: "Усе розібрано" });
    expect(done.closest("section")?.textContent ?? "").not.toMatch(/✕|Помилка/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Нові транзакції з’являться тут після наступного імпорту.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "До транзакцій" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
    expect(screen.getByRole("tab", { name: "До розбору" })).toBeTruthy();
  });

  it("BUD-12@poc FR 13, FR 2: while a doubtful pair waits, the empty queue does not say «Усе розібрано» and the counter counts the pair", async () => {
    const pairSide = (n: number) => ({
      transactionId: txId(n),
      accountId: ACC,
      amount: eur("-9.99"),
      date: "2026-10-05",
      counterparty: "Spotify",
    });
    const { api } = space({
      queue: [],
      groups: [],
      over: {
        "GET /v1/duplicate-proposals": {
          status: 200,
          body: { count: 1, items: [{ first: pairSide(91), second: pairSide(92) }], more: false },
        },
      },
    });
    open(api);
    expect(await screen.findByRole("tab", { name: nm("До розбору · 1") })).toBeTruthy();
    await screen.findByRole("heading", { name: nm("Можливі дублі · 1") });
    await act(async () => {});
    expect(screen.queryByRole("heading", { name: "Усе розібрано" })).toBeNull();
    expect(document.body.textContent).not.toContain("Усе розібрано");
  });

  it("DS-03@poc AC5: an empty «До розбору» shows the good state «Усе розібрано» with the check marker, no error marker, word, alert or loss colour", async () => {
    const { api } = space({ queue: [], groups: [] });
    open(api);
    const done = (await screen.findByRole("heading", { name: "Усе розібрано" })).closest("section")!;
    expect(done.textContent ?? "").not.toMatch(/✕|Помилка|Error/);
    expect(done.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(done.closest("[data-state=error]")).toBeNull();
    // The marker is the check of a finished job, in the brand colour on the info tint (canvas PocMoneyReviewDone).
    const marker = done.querySelector<HTMLElement>(".review-done-icon")!;
    expect(marker.getAttribute("aria-hidden")).toBe("true");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "transactions.css"),
      "utf8",
    ).replace(/\s+/g, " ");
    const rule = /\.review-done-icon \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toContain("color: var(--ws-brand)");
    expect(rule).not.toMatch(/loss|danger|error/);
    expect(/\.review-done \{([^}]*)\}/.exec(css)![1]!).not.toMatch(/loss|danger|error/);
  });

  it("BUD-12@poc EC2: after the last card «Усе розібрано» says how many were confirmed", async () => {
    const { api } = space({
      queue: [tx(1, "Starbucks", "-6.40")],
      groups: [group("g-star", "Starbucks", 1, "-6.40")],
    });
    open(api);
    await screen.findByRole("region", { name: "Starbucks" });
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    expect(await screen.findByRole("heading", { name: "Усе розібрано" })).toBeTruthy();
    expect(plain(screen.getByText(/підтверджено\./).textContent)).toBe(
      "1 транзакцію підтверджено. Нові з’являться тут після наступного імпорту.",
    );
  });

  it("BUD-12@poc AC9: an empty queue — no counter on «Транзакції», the tab without a number; 7 in the queue — 7 on both (FLW-35@poc FR 1, AC5)", async () => {
    const empty = space({ queue: [], groups: [] });
    const view = open(empty.api);
    await screen.findByRole("heading", { name: "Усе розібрано" });
    expect(screen.getByRole("link", { name: "Транзакції" })).toBeTruthy();
    expect(document.querySelector(".ws-nav-badge")).toBeNull();
    expect(document.querySelector(".tx-totals")).toBeNull();
    view.unmount();
    resetReviewCount();
    const seven = space({
      queue: Array.from({ length: 7 }, (_, i) => tx(i + 1, "Starbucks", "-1.00")),
      groups: [group("g-star", "Starbucks", 7, "-7.00")],
    });
    open(seven.api);
    await screen.findByRole("tab", { name: nm("До розбору · 7") });
    const link = screen.getByRole("link", { name: nm("Транзакції, 7 до розбору") });
    expect(link.querySelector(".ws-nav-badge")!.textContent).toBe("7");
  });

  it("BUD-12@poc FR 1: no card «До розбору» on the first screen — with 7 in the queue the root opens «Бюджет», «Головна» is not a page with cards yet, and the queue is only the tab of «Транзакції» and the menu counter", async () => {
    const seven = space({
      queue: Array.from({ length: 7 }, (_, i) => tx(i + 1, "Starbucks", "-1.00")),
      groups: [group("g-star", "Starbucks", 7, "-7.00")],
    });
    renderAt("#/", seven.api.client);
    await screen.findByRole("heading", { name: "Бюджет" });
    expect(screen.queryByRole("button", { name: "Розібрати" })).toBeNull();
    expect(document.body.textContent).not.toContain("До розбору");
    expect(document.body.textContent).not.toContain("Усе розібрано");
  });

  it("BUD-12@poc FR 11: no notification «Є що розібрати» — the bell has no counter and no such message, nor has the page, with 7 in the queue", async () => {
    const seven = space({
      queue: Array.from({ length: 7 }, (_, i) => tx(i + 1, "Starbucks", "-1.00")),
      groups: [group("g-star", "Starbucks", 7, "-7.00")],
    });
    open(seven.api);
    await screen.findByRole("tab", { name: nm("До розбору · 7") });
    const bell = screen.getByRole("button", { name: "Сповіщення" });
    expect(bell.textContent).toBe("");
    act(() => bell.click());
    expect(document.body.textContent).not.toContain("Є що розібрати");
  });

  it("BUD-12@poc AC4: no screen «Налаштування → Розбір транзакцій» — the settings have no such section", async () => {
    const empty = space({ queue: [], groups: [] });
    renderAt("#/settings", empty.api.client);
    await screen.findByRole("heading", { name: "Налаштування" });
    expect(document.body.textContent).not.toContain("Розбір транзакцій");
    expect(screen.queryByRole("link", { name: /розбір/i })).toBeNull();
  });

  it("BUD-12@poc «Стани інтерфейсу»: the skeleton of a card while loading, then «Не вдалося завантажити чергу» with «Спробувати ще раз» and the code", async () => {
    let fail = true;
    const { api } = space({
      queue: [tx(1, "Starbucks", "-6.40")],
      groups: [group("g-star", "Starbucks", 1, "-6.40")],
      over: {
        "GET /v1/transaction-review/merchant-groups": () =>
          fail
            ? {
                status: 500,
                body: {
                  type: "about:blank",
                  title: "Error",
                  status: 500,
                  code: "INTERNAL",
                  supportId: SUPPORT_ID,
                },
              }
            : {
                status: 200,
                body: {
                  count: 1,
                  items: [group("g-star", "Starbucks", 1, "-6.40")],
                  page: 1,
                  pageSize: 100,
                  transactionCount: 1,
                  ungrouped: { count: 0, totals: [] },
                  truncated: false,
                },
              },
      },
    });
    open(api);
    expect(
      document.querySelector(
        ".review[aria-busy='true'] .ws-skeleton, .review [aria-busy] , .review .ws-card",
      ),
    ).toBeTruthy();
    const alert = await findLoadError();
    expect(alert.textContent).toContain("Не вдалося завантажити чергу");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    act(() => within(alert).getByRole("button", { name: "Спробувати ще раз" }).click());
    await screen.findByRole("region", { name: "Starbucks" });
  });

  it("BUD-12@poc FR 3: a card offers exactly «Пропустити», «Змінити категорію» and «Підтвердити»; keyboard reaches each with a name", async () => {
    const { api } = space({
      queue: [tx(1, "Starbucks", "-6.40"), tx(2, "Amazon", "-84.99")],
      groups: [group("g-star", "Starbucks", 1, "-6.40"), group("g-amzn", "Amazon", 1, "-84.99")],
    });
    open(api);
    await screen.findByRole("region", { name: "Starbucks" });
    const names = within(card())
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? plain(b.textContent));
    expect(names).toEqual(["Пропустити", "Змінити категорію", "Підтвердити"]);
    for (const b of within(card()).getAllByRole("button")) expect(b.tabIndex).toBe(0);
  });

  /* Рішення ведучого (2026-11-21; власник не схвалював; BUD-12 S-058): the card shows the bank's text under the title. */
  describe("lead decision 2026-11-21: the bank's text on the card", () => {
    const BBVA =
      "COMPRA TARJ. 4999 PAGO CON TARJETA EN SUPERMERCADOS-ALIMENTACION-DE-BARRIO-SIN-ESPACIOS-0123456789 MADRID ES REF 2026111300123 OBSERVACIONES TARJETA 4999";
    const openCard = async (queue: Tx[]) => {
      const { api } = space({ queue, groups: [] });
      open(api);
      const one = await screen.findByRole("radio", { name: "По одній" });
      act(() => one.click());
      return screen.findByRole("region");
    };

    it("BUD-12@poc FR 2: without a merchant the description is always shown under the title", async () => {
      const c = await openCard([tx(1, null as unknown as string, "-0.01", { description: BBVA })]);
      const line = c.querySelector<HTMLElement>(".review-card-text")!;
      expect(line.textContent).toBe(BBVA);
      expect(within(c).getByRole("heading", { name: "Без отримувача / платника" })).toBeTruthy();
    });

    it("BUD-12@poc FR 2: with a merchant the description is shown only when it differs from the merchant", async () => {
      const same = await openCard([tx(1, "Starbucks", "-6.40", { description: " starbucks " })]);
      expect(same.querySelector(".review-card-text")).toBeNull();
      cleanup();
      const other = await openCard([tx(1, "Starbucks", "-6.40", { description: "STARBUCKS 0457 MADRID" })]);
      expect(other.querySelector(".review-card-text")!.textContent).toBe("STARBUCKS 0457 MADRID");
    });

    it("BUD-12@poc FR 2: no description, no line; the title links to the transaction details (S-047)", async () => {
      const c = await openCard([tx(1, "Starbucks", "-6.40")]);
      expect(c.querySelector(".review-card-text")).toBeNull();
      const link = within(c).getByRole("link", { name: "Starbucks" });
      expect(link.getAttribute("href")).toBe(`#/money/transactions/${txId(1)}`);
    });
  });
});

/** CMP-20 «Клавіатура» (#1273): F6 reaches «Відмінити» of each undo toast of the queue, and the focus comes back. */
describe("CMP-20@poc: the undo toasts of «До розбору» from the keyboard (#1273)", () => {
  const f6 = async (from: Element) => {
    const e = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
    await act(async () => void from.dispatchEvent(e));
    return e;
  };
  const toastAction = () =>
    within(document.querySelector<HTMLElement>(".ws-toast")!).getByRole("button", { name: "Відмінити" });
  async function oneByOne() {
    const s = space({ queue: twelve(), groups: groupsOfTwelve() });
    open(s.api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    return { ...s, one };
  }

  it("CMP-20@poc: «Категорію підтверджено» — F6 moves the focus to «Відмінити», it works, the focus goes back", async () => {
    const { api, one } = await oneByOne();
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    await screen.findByRole("region", { name: "Amazon" });
    one.focus();
    expect(toastAction().getAttribute("aria-keyshortcuts")).toBe("Control+Z Meta+Z");
    expect((await f6(one)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(toastAction());
    await act(async () => toastAction().click());
    await screen.findByRole("region", { name: "Starbucks" });
    expect(posts(api, `/v1/transactions/${txId(1)}/review/reopen`)).toHaveLength(1);
    expect(document.querySelector(".ws-toast")).toBeNull();
    expect(document.activeElement).toBe(one);
  });

  it("CMP-20@poc: «Транзакцію пропущено» — F6 and Ctrl+Z reach «Відмінити», Esc gives the focus back", async () => {
    const { one } = await oneByOne();
    act(() => within(card()).getByRole("button", { name: "Пропустити" }).click());
    expect(document.querySelector(".ws-toast")!.textContent).toContain("Транзакцію пропущено");
    one.focus();
    await f6(one);
    expect(document.activeElement).toBe(toastAction());
    fireEvent.keyDown(toastAction(), { key: "Escape" });
    expect(document.querySelector(".ws-toast")).toBeNull();
    expect(document.activeElement).toBe(one);
    // A new toast; Ctrl+Z presses «Відмінити» from anywhere in the page.
    act(() => within(card()).getByRole("button", { name: "Пропустити" }).click());
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector(".ws-toast")).toBeNull();
  });

  it("CMP-20@poc: «Категорію підтверджено для N транзакцій» — F6 moves the focus to «Відмінити», the group comes back, the focus goes back", async () => {
    const undone: string[] = [];
    const { api, state } = space({
      queue: [],
      extra: 5,
      groups: [group("g-silpo", "Сільпо", 5, "-50.00", { suggestedCategoryId: FOOD })],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/transactions": {
          status: 200,
          body: { items: [1, 2, 3, 4, 5].map((n) => txId(700 + n)), nextCursor: null },
        },
        "POST /v1/bulk-actions": () => {
          state.extra = 0;
          return {
            status: 201,
            body: {
              id: "a1",
              action: "transactions.confirm-category",
              background: false,
              status: "completed",
              count: 5,
              processed: 5,
              changed: 5,
              skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
              skippedRecords: [],
              undo: { available: true, until: "2099-01-01T00:00:00Z", restored: 0, notRestored: 0 },
              createdAt: "2026-11-17T12:00:00Z",
              endedAt: "2026-11-17T12:00:00Z",
            },
          };
        },
        "POST /v1/bulk-actions/a1/undo": () => {
          undone.push("a1");
          state.extra = 5;
          return {
            status: 200,
            body: {
              id: "a1",
              action: "transactions.confirm-category",
              status: "undone",
              undo: { available: false, until: null, restored: 5, notRestored: 0 },
            },
          };
        },
      },
    });
    open(api);
    const confirm = await screen.findByRole("button", { name: nm("Підтвердити 5") });
    await act(async () => confirm.click());
    await waitFor(() => expect(document.querySelector(".ws-toast")).not.toBeNull());
    expect(plain(document.querySelector(".ws-toast")!.textContent)).toContain("для 5 транзакцій");
    const anchor = screen.getByRole("link", { name: /Транзакції/ });
    anchor.focus();
    expect((await f6(anchor)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(toastAction());
    await act(async () => toastAction().click());
    await waitFor(() => expect(undone).toEqual(["a1"]));
    expect(document.querySelector(".ws-toast")).toBeNull();
    expect(document.activeElement).toBe(anchor);
  });

  it("CMP-20@poc: with no toast to undo F6 is left to the browser", async () => {
    const { one } = await oneByOne();
    one.focus();
    expect((await f6(one)).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(one);
  });
});

const bulkReport = (action: string, n: number) => ({
  id: "a1",
  action,
  background: false,
  status: "completed",
  count: n,
  processed: n,
  changed: n,
  skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
  skippedRecords: [],
  undo: { available: true, until: "2099-01-01T00:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-11-17T12:00:00Z",
  endedAt: "2026-11-17T12:00:00Z",
});

describe("BUD-12@poc E-3 (#1499): «лишилось N на <сума>», the opened group, the cards after the groups", () => {
  it("BUD-12@poc FR 15: the progress says «лишилось N на <сума>» with `unreviewed` of the API — the sum in the currency of the space, with kopecks, no sign", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      sum: { amount: "34120.60", currency: "EUR" },
    });
    open(api);
    await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
    await waitFor(() => expect(progress()).toBe("0 з 12 · лишилось 12 на 34 120,60 €34 120,60 євро"));
    expect(screen.getByRole("progressbar", { name: "Розібрано" }).getAttribute("aria-valuemax")).toBe("12");
  });

  it("BUD-12@poc FR 15: «Приховати суми» — the sum of the progress is «•••» and its figures are not in the page", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      sum: { amount: "34120.60", currency: "EUR" },
    });
    render(
      <I18nProvider initialLocale="uk">
        <HideAmountsProvider initialHidden>
          <AuthApiProvider value={api.client}>
            <ReviewQueue />
          </AuthApiProvider>
        </HideAmountsProvider>
      </I18nProvider>,
    );
    await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
    await waitFor(() => expect(progress()).toBe("0 з 12 · лишилось 12 на •••€"));
    expect(document.body.textContent).not.toContain("34 120");
  });

  it("BUD-12@poc FR 15: when no record could be converted (`total` null) the progress has no sum, only «лишилось N»", async () => {
    const { api } = space({ queue: twelve(), groups: groupsOfTwelve(), sum: null });
    open(api);
    await screen.findByRole("list", { name: "Отримувачі / платники в черзі" });
    expect(progress()).toBe("0 з 12 · лишилось 12");
  });

  it("BUD-12@poc FR 14: a click on the row of a group opens it under the row — «Чому Сільпо» with the bank's descriptions and the match, the first 4 transactions and «Показати всі 6»; one group is open", async () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      tx(i + 1, "Сільпо", "-10.00", { description: `СІЛЬПО ${i + 1}` }),
    );
    const { api } = space({
      queue: six,
      groups: [
        group("g-silpo", "Сільпо", 6, "-60.00", { suggestedCategoryId: FOOD }),
        group("g-b", "Uber", 1, "-5.00"),
      ],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/explanation": {
          status: 200,
          body: {
            moreTexts: false,
            nameSource: "bank_description",
            texts: [
              { text: "СІЛЬПО 1", count: 4, match: { start: 0, end: 6 } },
              { text: "Silpo market", count: 2, match: null },
            ],
          },
        },
      },
    });
    open(api);
    const row = (await screen.findByText("Сільпо", { selector: ".review-group-merchant" })).closest(
      ".review-group-row",
    )!;
    act(() => (row as HTMLElement).click());
    const why = await screen.findByRole("region", { name: "Чому Сільпо" });
    expect(plain(why.textContent)).toContain("Назву взято з опису банку. Описи в групі:");
    expect(why.querySelector("b")!.textContent).toBe("СІЛЬПО");
    expect(within(why).getByText("Silpo market")).toBeTruthy();
    expect(plain(why.textContent)).toContain("4 транзакції");
    const list = await screen.findByRole("list", { name: "Транзакції групи «Сільпо»" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(4));
    expect(row.closest("li")!.getAttribute("data-open")).toBe("true");
    act(() => screen.getByRole("button", { name: "Показати всі 6" }).click());
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(6));
    expect(screen.queryByRole("button", { name: "Показати всі 6" })).toBeNull();
    // One group at a time: opening another closes this one.
    act(() => screen.getByRole("button", { name: "Розгорнути групу «Uber»" }).click());
    expect(screen.queryByRole("region", { name: "Чому Сільпо" })).toBeNull();
    expect(document.querySelectorAll("[data-open]")).toHaveLength(1);
  });

  it("BUD-12@poc FR 14: the flag of a transaction in the opened group is off — it stays in the queue, «Підтвердити» counts one less and confirms the others", async () => {
    const four = Array.from({ length: 4 }, (_, i) => tx(i + 1, "Сільпо", "-10.00"));
    const sent: string[][] = [];
    const { api, state } = space({
      queue: four,
      groups: [group("g-silpo", "Сільпо", 4, "-40.00", { suggestedCategoryId: FOOD })],
      over: {
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string; selection: { ids: string[] } };
          sent.push(body.selection.ids);
          state.queue = state.queue.filter((q) => !body.selection.ids.includes(q.id));
          return { status: 201, body: bulkReport(body.action, body.selection.ids.length) };
        },
      },
    });
    open(api);
    const expand = await screen.findByRole("button", { name: "Розгорнути групу «Сільпо»" });
    act(() => expand.click());
    const [first] = await screen.findAllByRole("checkbox", {
      name: /^Підтвердити разом з групою: /,
      checked: true,
    });
    expect(screen.getAllByRole("checkbox", { name: /^Підтвердити разом з групою/ })).toHaveLength(4);
    act(() => first!.click());
    expect(screen.getByRole("button", { name: nm("Підтвердити 3") })).toBeTruthy();
    await act(async () => screen.getByRole("button", { name: nm("Підтвердити 3") }).click());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual([txId(2), txId(3), txId(4)]);
    expect(state.queue.map((q) => q.id)).toEqual([txId(1)]);
  });

  it("BUD-12@poc FR 14: next to «Запам'ятати й підтвердити групу» the opened group says to how many transactions of the queue the rule applies (the API's `rule-preview`)", async () => {
    const { api } = space({
      queue: [],
      extra: 64,
      groups: [group("g-silpo", "Сільпо", 64, "-640.00", { suggestedCategoryId: FOOD })],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/rule-preview": {
          status: 200,
          body: { count: 63 },
        },
      },
    });
    open(api);
    const expand = await screen.findByRole("button", { name: "Розгорнути групу «Сільпо»" });
    act(() => expand.click());
    await screen.findByText("Застосується до 63 таких транзакцій у черзі і до нових");
    expect(screen.getByRole("button", { name: "Запам’ятати й підтвердити групу" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /^Запам/ })).toBeNull();
    expect(api.calls.some((c) => c.path.endsWith("/rule-preview"))).toBe(true);
  });

  it("BUD-12@poc «Стани інтерфейсу»: when the explanation or the transactions of an opened group fail to load (network), the panel says so with «Спробувати ще раз», and the retry loads them", async () => {
    let fail = true;
    const two = [tx(1, "Сільпо", "-10.00"), tx(2, "Сільпо", "-10.00")];
    const { api } = space({
      queue: two,
      groups: [group("g-silpo", "Сільпо", 2, "-20.00", { suggestedCategoryId: FOOD })],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/explanation": () =>
          fail
            ? "network"
            : {
                status: 200,
                body: {
                  moreTexts: false,
                  nameSource: "counterparty",
                  texts: [{ text: "Сільпо", count: 2, match: null }],
                },
              },
      },
    });
    open(api);
    const expand = await screen.findByRole("button", { name: "Розгорнути групу «Сільпо»" });
    act(() => expand.click());
    const alert = await screen.findByText("Не вдалося завантажити склад групи.");
    // «Підтвердити» of the row still works: the failure is only of the panel.
    expect(screen.getByRole("button", { name: nm("Підтвердити 2") })).toBeTruthy();
    fail = false;
    act(() =>
      within(alert.closest("[role=alert]") as HTMLElement)
        .getByRole("button", { name: "Спробувати ще раз" })
        .click(),
    );
    await screen.findByText("Назву взято з поля «отримувач / платник» транзакцій. Описи в групі:");
    expect(screen.queryByText("Не вдалося завантажити склад групи.")).toBeNull();
  });

  it("BUD-12@poc FR 14: the transactions of `ungrouped` follow the groups as cards; with no groups at all the queue is the cards of the ungrouped ones, no table", async () => {
    const none = [1, 2, 3].map((n) =>
      tx(n, null as unknown as string, "-20.00", { description: `BANK ${n}` }),
    );
    const { api } = space({ queue: none, groups: [], ungrouped: none.map((t) => t.id) });
    open(api);
    const one = await screen.findByRole("region", { name: "Без отримувача / платника" });
    expect(within(one).getByText("BANK 1")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Отримувачі / платники в черзі" })).toBeNull();
    expect(progress()).toBe("0 з 3 · лишилось 3");
  });

  it("BUD-12@poc FR 14: a failing read of the cards of `ungrouped` shows the error of the queue with the code and «Спробувати ще раз»", async () => {
    const none = [tx(1, null as unknown as string, "-20.00")];
    let fail = true;
    const { api } = space({
      queue: none,
      groups: [group("g-shell", "Shell", 2, "-50.00")],
      ungrouped: none.map((t) => t.id),
      over: {
        "GET /v1/transaction-review/ungrouped/transactions": () =>
          fail
            ? {
                status: 500,
                body: {
                  type: "about:blank",
                  title: "x",
                  status: 500,
                  code: "INTERNAL",
                  supportId: SUPPORT_ID,
                },
              }
            : { status: 200, body: { items: none.map((t) => t.id), nextCursor: null } },
      },
    });
    open(api);
    const alert = await screen.findByText(`Код: ${SUPPORT_ID}`);
    fail = false;
    act(() =>
      within(alert.closest("[role=status]") as HTMLElement)
        .getByRole("button", { name: "Спробувати ще раз" })
        .click(),
    );
    await screen.findByRole("region", { name: "Без отримувача / платника" });
  });
});

describe("BUD-21@main-flows FR 13, FR 14: the unsure question under the decided row of «До розбору»", () => {
  const QUESTION = `GET /v1/transaction-review/transactions/${txId(1)}/rule-question`;
  const CREATE = `POST /v1/transaction-review/transactions/${txId(1)}/rule-question/create-rule`;
  const question = {
    transactionId: txId(1),
    merchant: "Rozetka",
    categoryId: HOME,
    agreeing: 11,
    matched: 26,
  };
  const NOT_FOUND = {
    status: 404,
    body: { type: "about:blank", title: "n", status: 404, code: "NOT_FOUND" },
  };
  const decide = async (api: ReturnType<typeof fakeApi>) => {
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    await act(async () => within(card()).getByRole("button", { name: "Підтвердити" }).click());
  };

  it("BUD-21@main-flows FR 13, AC18: after the person decides the row, the question «в 11 з 26» asks whether to put the category for the merchant always, with «Створити правило» and a close; «Створити правило» creates it once", async () => {
    let held: () => { state: { queue: { id: string }[] } } = () => ({ state: { queue: [] } });
    let hadQuestion = false;
    const { api, state } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: {
        // Like the server: the question exists only for a transaction still queued (404 once it is confirmed).
        [QUESTION]: () => {
          if (!held().state.queue.some((q) => q.id === txId(1))) return NOT_FOUND;
          hadQuestion = true;
          return { status: 200, body: question };
        },
        // Like the server: «Створити правило» answers for a transaction that had the question, also once it is confirmed
        // (AC18), and 404 for one that never had it.
        [CREATE]: () => (hadQuestion ? { status: 200, body: { ruleId: RULE, created: true } } : NOT_FOUND),
      },
    });
    held = () => ({ state });
    await decide(api);
    const asked = await screen.findByRole("region", { name: "Питання про правило" });
    expect(within(asked).getByText("Ставити «Дім» для Rozetka завжди?")).toBeTruthy();
    expect(plain(asked.textContent)).toContain("в 11 з 26 минулих покупок");
    expect(within(asked).getByRole("button", { name: "Закрити питання" })).toBeTruthy();
    expect(posts(api, CREATE.replace("POST ", ""))).toHaveLength(0);
    await act(async () => within(asked).getByRole("button", { name: "Створити правило" }).click());
    expect(await within(asked).findByText("Правило створено: Rozetka → Дім.")).toBeTruthy();
    expect(posts(api, CREATE.replace("POST ", ""))).toHaveLength(1);
  });

  it("BUD-21@main-flows FR 13, AC18: the person puts another category in the row — the question is asked about that category, and «Створити правило» makes the rule for it", async () => {
    const asked: (string | null)[] = [];
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: {
        [QUESTION]: (_call, url) => {
          asked.push(url.searchParams.get("categoryId"));
          return { status: 200, body: { ...question, categoryId: FOOD, agreeing: 9 } };
        },
        [CREATE]: { status: 200, body: { ruleId: RULE, created: true } },
      },
    });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    act(() => within(card()).getByRole("button", { name: "Змінити категорію" }).click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    await act(async () => within(dialog).getByRole("option", { name: "Продукти" }).click());
    const region = await screen.findByRole("region", { name: "Питання про правило" });
    expect(asked).toEqual([FOOD]);
    expect(within(region).getByText("Ставити «Продукти» для Rozetka завжди?")).toBeTruthy();
    expect(plain(region.textContent)).toContain("в 9 з 26 минулих покупок");
    await act(async () => within(region).getByRole("button", { name: "Створити правило" }).click());
    expect(await within(region).findByText("Правило створено: Rozetka → Продукти.")).toBeTruthy();
    expect(posts(api, CREATE.replace("POST ", "")).map((c) => c.body)).toEqual([{ categoryId: FOOD }]);
  });

  it("BUD-21@main-flows FR 13, AC18: «Підтвердити» on a group asks the question of its first transaction before confirming, and «Створити правило» then creates the rule", async () => {
    const two = [tx(1, "Rozetka", "-10.00"), tx(2, "Rozetka", "-20.00")];
    let held: () => { state: { queue: { id: string }[] } } = () => ({ state: { queue: [] } });
    let hadQuestion = false;
    const { api, state } = space({
      queue: two,
      groups: [group("g-roz", "Rozetka", 2, "-30.00", { suggestedCategoryId: HOME })],
      over: {
        [QUESTION]: () => {
          if (!held().state.queue.some((q) => q.id === txId(1))) return NOT_FOUND;
          hadQuestion = true;
          return { status: 200, body: question };
        },
        [CREATE]: () => (hadQuestion ? { status: 200, body: { ruleId: RULE, created: true } } : NOT_FOUND),
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string; selection: { ids: string[] } };
          state.queue = state.queue.filter((q) => !body.selection.ids.includes(q.id));
          return { status: 201, body: bulkReport(body.action, body.selection.ids.length) };
        },
      },
    });
    held = () => ({ state });
    open(api);
    const confirm = await screen.findByRole("button", { name: nm("Підтвердити 2") });
    act(() => confirm.click());
    const asked = await screen.findByRole("region", { name: "Питання про правило" });
    expect(plain(asked.textContent)).toContain("в 11 з 26 минулих покупок");
    await act(async () => within(asked).getByRole("button", { name: "Створити правило" }).click());
    expect(await within(asked).findByText("Правило створено: Rozetka → Дім.")).toBeTruthy();
    expect(posts(api, CREATE.replace("POST ", ""))).toHaveLength(1);
  });

  it("BUD-21@main-flows FR 13: a question that takes over 1.5 s does not hold «Підтвердити» — the row is confirmed without it", async () => {
    const { api, state } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: { [QUESTION]: () => new Promise<never>(() => undefined) },
    });
    open(api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    act(() => within(card()).getByRole("button", { name: "Підтвердити" }).click());
    // Held for the question's wait, not for ever: the row is confirmed after 1.5 s.
    expect(state.queue.some((q) => q.id === txId(1))).toBe(true);
    await waitFor(() => expect(state.queue.some((q) => q.id === txId(1))).toBe(false), { timeout: 3000 });
    expect(screen.queryByRole("region", { name: "Питання про правило" })).toBeNull();
  });

  it("BUD-21@main-flows FR 13: the close removes the question and creates nothing", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: { [QUESTION]: { status: 200, body: question } },
    });
    await decide(api);
    const asked = await screen.findByRole("region", { name: "Питання про правило" });
    fireEvent.click(within(asked).getByRole("button", { name: "Закрити питання" }));
    expect(screen.queryByRole("region", { name: "Питання про правило" })).toBeNull();
    expect(posts(api, CREATE.replace("POST ", ""))).toHaveLength(0);
  });

  it("BUD-21@main-flows FR 14: a row without an unsure rule of its merchant (the server answers 404) has no question, and there is no counter «Потребують рішення»", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: {
        [QUESTION]: {
          status: 404,
          body: { type: "about:blank", title: "n", status: 404, code: "NOT_FOUND" },
        },
      },
    });
    await decide(api);
    await screen.findByRole("region", { name: "Amazon" });
    expect(screen.queryByRole("region", { name: "Питання про правило" })).toBeNull();
    expect(screen.queryByText(/Потребують рішення/)).toBeNull();
  });

  it("BUD-21@main-flows AC18, FIN-03@main-flows AC14: the list «Транзакції» never shows the question and never asks for it", async () => {
    const { api } = space({
      queue: twelve(),
      groups: groupsOfTwelve(),
      over: { [QUESTION]: { status: 200, body: question } },
    });
    renderAt("#/money/transactions", api.client);
    await screen.findByRole("tab", { name: nm("До розбору · 12") });
    expect(screen.queryByRole("region", { name: "Питання про правило" })).toBeNull();
    expect(api.calls.filter((c) => c.path.endsWith("/rule-question"))).toHaveLength(0);
  });
});

describe("BUD-01@poc AC25 (#2948): no silent confirmation without a category", () => {
  const dozen = Array.from({ length: 12 }, (_, i) => txId(800 + i));
  const named = (name: string) => screen.queryByRole("button", { name: nm(name) });
  const toastText = () => plain(document.querySelector(".ws-toast")!.textContent);

  /** A group «Сільпо» of 12 without a category, and one more merchant so that «Мерчанти» stays. */
  function uncategorisedGroup(over: Record<string, unknown> = {}) {
    const actions: { action: string; ids: string[]; params: unknown }[] = [];
    const undone: string[] = [];
    const s = space({
      queue: [],
      extra: 13,
      groups: [
        group("g-silpo", "Сільпо", 12, "-312.40", over),
        group("g-x", "Uber", 1, "-1.00", { suggestedCategoryId: CAFE }),
      ],
      over: {
        "GET /v1/transaction-review/merchant-groups/g-silpo/transactions": {
          status: 200,
          body: { items: dozen, nextCursor: null },
        },
        "POST /v1/bulk-actions": (call) => {
          const body = call.body as { action: string; selection: { ids: string[] }; params: unknown };
          actions.push({ action: body.action, ids: body.selection.ids, params: body.params });
          if (body.action === "transactions.confirm-category") s.state.extra -= body.selection.ids.length;
          return { status: 201, body: bulkReport(body.action, body.selection.ids.length) };
        },
        "POST /v1/bulk-actions/a1/undo": () => {
          undone.push("a1");
          s.state.extra += 12;
          return {
            status: 200,
            body: {
              ...bulkReport("transactions.confirm-category", 12),
              status: "undone",
              undo: { available: false, until: null, restored: 12, notRestored: 0 },
            },
          };
        },
      },
    });
    return { ...s, actions, undone };
  }

  async function pick(name: string) {
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() =>
      within(dialog)
        .getByRole("button", { name: /^Категорія/ })
        .click(),
    );
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Знайти категорію" }), {
      target: { value: name },
    });
    await act(async () => within(dialog).getAllByRole("option", { name })[0]!.click());
  }

  it("BUD-01@poc AC25: the group of 12 has no «Підтвердити» — only «Обрати категорію» and «Лишити без категорії»; nothing is sent", async () => {
    const { api, actions } = uncategorisedGroup();
    open(api);
    await screen.findByRole("button", { name: nm("Лишити 12 без категорії") });
    expect(named("Обрати категорію для 12")).toBeTruthy();
    expect(named("Підтвердити 12")).toBeNull();
    expect(actions).toEqual([]);
  });

  it("BUD-01@poc AC25: «Лишити без категорії» confirms all 12 as they are; «Відмінити» brings them back", async () => {
    const { api, actions, undone } = uncategorisedGroup();
    open(api);
    const leave = await screen.findByRole("button", { name: nm("Лишити 12 без категорії") });
    await act(async () => leave.click());
    await waitFor(() => expect(progress()).toBe("12 з 13 · лишилось 1"));
    expect(actions).toEqual([{ action: "transactions.confirm-category", ids: dozen, params: {} }]);
    expect(toastText()).toContain("Лишено без категорії: 12 транзакцій");
    await act(async () =>
      within(document.querySelector<HTMLElement>(".ws-toast")!)
        .getByRole("button", { name: "Відмінити" })
        .click(),
    );
    await waitFor(() => expect(undone).toEqual(["a1"]));
    await waitFor(() => expect(progress()).toBe("0 з 13 · лишилось 13"));
  });

  it("BUD-01@poc AC25: «Обрати категорію» sets the picked category on all 12, then confirms them", async () => {
    const { api, actions } = uncategorisedGroup();
    open(api);
    const choose = await screen.findByRole("button", { name: nm("Обрати категорію для 12") });
    act(() => choose.click());
    await pick("Пальне");
    await waitFor(() => expect(actions).toHaveLength(2));
    expect(actions).toEqual([
      { action: "transactions.set-category", ids: dozen, params: { categoryId: FUEL } },
      { action: "transactions.confirm-category", ids: dozen, params: {} },
    ]);
  });

  it("BUD-01@poc AC25: a mixed group says on its closed row that some may have no category, and what «Підтвердити» sets", async () => {
    const { api, actions } = uncategorisedGroup({ suggestedCategoryId: HOME, mixedCategories: true });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 12") });
    expect(
      screen.getByText(
        "У групі різні категорії або є транзакції без категорії: «Підтвердити» призначить усім «Дім».",
      ),
    ).toBeTruthy();
    expect(named("Лишити 12 без категорії")).toBeNull();
    await act(async () => screen.getByRole("button", { name: nm("Підтвердити 12") }).click());
    await waitFor(() => expect(actions).toHaveLength(2));
    expect(actions[0]).toEqual({
      action: "transactions.set-category",
      ids: dozen,
      params: { categoryId: HOME },
    });
  });

  it("BUD-01@poc AC25: a group whose transactions all have the suggested category is as before", async () => {
    const { api } = uncategorisedGroup({ suggestedCategoryId: FOOD });
    open(api);
    await screen.findByRole("button", { name: nm("Підтвердити 12") });
    expect(named("Лишити 12 без категорії")).toBeNull();
    expect(named("Обрати категорію для 12")).toBeNull();
    expect(screen.queryByText(/без категорії/i)).toBeNull();
  });

  it("BUD-01@poc AC25: a group of one transaction keeps both labels without a number", async () => {
    const { api } = space({
      queue: twelve(),
      groups: [
        group("g-one", "Сільпо", 1, "-10.00", { suggestedCategoryId: null }),
        group("g-shell", "Shell", 2, "-50.00"),
      ],
    });
    open(api);
    await screen.findByRole("button", { name: nm("Лишити без категорії") });
    expect(named("Обрати категорію")).toBeTruthy();
  });

  async function card1() {
    const s = space({ queue: twelve(), groups: groupsOfTwelve(), uncategorised: [txId(1)] });
    open(s.api);
    const one = await screen.findByRole("radio", { name: "По одній" });
    act(() => one.click());
    await screen.findByRole("region", { name: "Starbucks" });
    return s;
  }
  const inCard = (name: string) => within(card()).queryByRole("button", { name });

  it("BUD-01@poc AC25: a card without a category has no «Підтвердити»; with one it is as before", async () => {
    await card1();
    expect(inCard("Підтвердити")).toBeNull();
    expect(inCard("Обрати категорію")).toBeTruthy();
    expect(inCard("Лишити без категорії")).toBeTruthy();
    expect(inCard("Пропустити")).toBeTruthy();
    act(() => inCard("Пропустити")!.click());
    await screen.findByRole("region", { name: "Amazon" });
    expect(inCard("Підтвердити")).toBeTruthy();
    expect(inCard("Лишити без категорії")).toBeNull();
    expect(inCard("Обрати категорію")).toBeNull();
  });

  it("BUD-01@poc AC25: «Обрати категорію» on a card sets the category and confirms", async () => {
    const { api } = await card1();
    act(() => inCard("Обрати категорію")!.click());
    await pick("Пальне");
    await screen.findByRole("region", { name: "Amazon" });
    expect(posts(api, `/v1/transactions/${txId(1)}/review/confirm`)[0]!.body).toEqual({
      version: 1,
      categoryId: FUEL,
    });
  });

  it("BUD-01@poc AC25: «Лишити без категорії» on a card confirms without one; Ctrl+Z from the keyboard brings it back", async () => {
    const { api } = await card1();
    const leave = inCard("Лишити без категорії")!;
    leave.focus();
    expect(document.activeElement).toBe(leave);
    await act(async () => leave.click());
    await screen.findByRole("region", { name: "Amazon" });
    expect(posts(api, `/v1/transactions/${txId(1)}/review/confirm`)[0]!.body).toEqual({
      version: 1,
      categoryId: null,
    });
    expect(toastText()).toContain("Лишено без категорії");
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    await screen.findByRole("region", { name: "Starbucks" });
    expect(posts(api, `/v1/transactions/${txId(1)}/review/reopen`)).toHaveLength(1);
  });
});
