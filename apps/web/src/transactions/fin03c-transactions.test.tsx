import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { cssDeclarations } from "@willowsum/ui/tokens";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors, layout } from "@willowsum/ui";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { endSession } from "../auth/session.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { findLoadError } from "../testing/findError.ts";

/**
 * FIN-03@poc c) / DAT-01@poc: S-046 «Транзакції» — the list, its toolbar, sort, pagination and states (canvas
 * PocMoneyTx, PocMoneyTxEmpty, PocMoneyTxLoading, PocMoneyTxError, PocMoneyTxNoResults; «Тексти» PocMoneyTxTexts).
 * The server pages, sorts and searches: the fake API answers by the query it receives. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const ACC2 = "00000000-0000-4000-8000-000000000002";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const TOTAL = 42;
const txId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });

function tx(n: number, over: Record<string, unknown> = {}) {
  return {
    id: txId(n),
    accountId: n % 2 ? ACC : ACC2,
    amount: eur(n === 1 ? "3400.00" : `-${n}.50`),
    type: n === 1 ? "income" : "expense",
    date: `2026-10-${String(31 - (n % 28)).padStart(2, "0")}`,
    counterparty: `Мерчант ${n}`,
    description: null,
    status: "posted",
    source: "manual",
    hidden: false,
    split: null,
    categoryId: (n === 1 ? null : FOOD) as string | null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: [],
    review: null,
    version: 1,
    recordedAt: "2026-10-31T09:14:00Z",
    ...over,
  };
}
const ALL = Array.from({ length: TOTAL }, (_, i) => tx(i + 1));
ALL[0] = tx(1, {
  counterparty: "Сільпо",
  status: "pending",
  note: "чек",
  tags: [{ id: txId(900), name: "родина" }],
});
ALL[1] = tx(2, {
  split: {
    mode: "months",
    needsReview: false,
    parts: [1, 2, 3].map(() => ({ categoryId: FOOD, month: null, amount: eur("-1.00") })),
  },
});

const total = (amount: string | null, over: Record<string, unknown> = {}) => ({
  total: amount === null ? null : eur(amount),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
  ...over,
});
const SUMMARY = {
  currency: "EUR",
  income: total("3400.00"),
  expense: total("-1015.30"),
  difference: total("2384.70"),
};

const account = (id: string, name: string, last4: string) => ({
  id,
  kind: "current",
  group: "cash",
  name,
  institution: null,
  number: { last4, masked: `••${last4}` },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: { total: eur("1.00"), approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
});
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Харчування",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [
      {
        id: FOOD,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Продукти",
        renamed: false,
        icon: "budget",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: null,
        hidden: false,
        deletable: true,
      },
    ],
  },
];

type Handlers = Record<string, Reply | ((call: Call, url: URL) => Reply | Promise<Reply>)>;

/** The list answers by `page`, `pageSize` and `filter=search.has:` of the query, as the server does. */
function listReply(rows: readonly ReturnType<typeof tx>[], summary = SUMMARY) {
  return (_call: Call, url: URL): Reply => {
    const q = url.searchParams;
    const search = (q.get("filter") ?? "").replace(/^search\.has:/, "");
    const shown = search ? rows.filter((r) => r.counterparty.includes(search)) : rows;
    const page = Number(q.get("page") ?? "1");
    const size = Number(q.get("pageSize") ?? "25");
    const items = shown.slice((page - 1) * size, page * size);
    return {
      status: 200,
      body: {
        items,
        page,
        pageSize: size,
        count: shown.length,
        from: items.length ? (page - 1) * size + 1 : 0,
        to: (page - 1) * size + items.length,
        summary,
      },
    };
  };
}

function handlers(rows: readonly ReturnType<typeof tx>[] = ALL, over: Handlers = {}): Handlers {
  const out: Handlers = {
    "GET /v1/transactions": listReply(rows),
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [account(ACC, "Поточний", "4417"), account(ACC2, "Кредитна", "9021")],
        nextCursor: null,
      },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
  };
  return { ...out, ...over };
}

function open(h: Handlers = handlers()) {
  // The query of each list request, in order (the fake API's calls keep the path only).
  const queries: URLSearchParams[] = [];
  const list = h["GET /v1/transactions"];
  const api = fakeApi({
    ...h,
    "GET /v1/transactions": (call: Call, url: URL) => {
      queries.push(url.searchParams);
      return typeof list === "function" ? list(call, url) : list!;
    },
  });
  renderAt("#/money/transactions", api.client);
  const lists = () => queries;
  const lastQuery = () => queries.at(-1) ?? new URLSearchParams();
  return { api, lists, lastQuery };
}

const table = () => document.querySelector<HTMLElement>(".tx-table")!;
const loaded = () =>
  waitFor(() => expect(screen.getAllByRole("link", { name: /^Мерчант 3,/ }).length).toBe(1));
const toolbar = () => screen.getByRole("toolbar", { name: "Керування списком" });
const headButtons = () => [...table().querySelectorAll<HTMLButtonElement>(".ws-sort-header")];
const headButton = (name: string) => headButtons().find((b) => b.textContent?.startsWith(name))!;
/** The heading text without the CMP-26 sort arrow («Дата і час▼» → «Дата і час»). */
const headText = (el: Element) => el.textContent?.replace(/[▲▼↕]$/, "");
/** How the screen reader hears the sort of a column: `aria-sort` of its heading cell (CMP-26). */
const spokenSort = (name: string) => headButton(name).closest("th")!.getAttribute("aria-sort");
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("FIN-03@poc c): the table of «Транзакції» (S-046)", () => {
  it("FIN-03@poc AC13, DS-04@poc FR 8: columns «Отримувач / платник, Категорія, Рахунок, Дата і час, Тип, Сума», newest first by «Дата і час» (highlighted with its arrow), the other sortable columns with the grey double arrow, no grouping by days and no sort menu (FLW-19@poc FR 1)", async () => {
    const { lastQuery } = open();
    await loaded();
    const head = table().querySelector("thead tr")!;
    // The columns; the first cell is the «Вибрати сторінку» checkbox of the selection mode (DAT-03@poc FR 1).
    const columns = [...head.children].filter((c) => !c.matches(".ws-dtable-select"));
    expect(columns.map(headText)).toEqual([
      "Отримувач / платник",
      "Категорія",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    expect(lastQuery().get("sort")).toBe("-date");
    expect(headButton("Дата і час").dataset.sort).toBe("desc");
    expect(spokenSort("Дата і час")).toBe("descending");
    fireEvent.mouseEnter(headButton("Дата і час"));
    expect(screen.getByRole("tooltip").textContent).toBe("Сортувати за: дата і час");
    fireEvent.mouseLeave(headButton("Дата і час"));
    expect(headButton("Отримувач / платник").dataset.sort).toBe("none");
    expect(headButton("Сума").dataset.sort).toBe("none");
    // «Категорія» and «Рахунок» are not in the server's sort whitelist: plain headers, no arrow.
    expect(headButtons().map(headText)).toEqual(["Отримувач / платник", "Дата і час", "Сума"]);
    expect(table().querySelectorAll("tbody tr").length).toBe(25);
    expect(table().querySelector("h2, h3, [role='heading']")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Сортувати$/ })).toBeNull();
  });

  it("GRID-02@poc FR 9: the list toolbar has no column picker and no «Картки / Таблиця» switch; a table sorts by its headers only, the toolbar's sort button is hidden but for the card form, and its menu is a keyboard one", async () => {
    open();
    await loaded();
    const bar = toolbar();
    // One view — the table: no switch of the view and no choice of columns anywhere in the toolbar.
    const names = within(bar)
      .getAllByRole("button", { hidden: true })
      .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
    expect(names.filter((n) => /колонк|картк|таблиц|вигляд|розкладк/i.test(n))).toEqual([]);
    expect(within(bar).queryByRole("radio")).toBeNull();
    expect(within(bar).queryByRole("switch")).toBeNull();
    // The table sorts by its headers (the sortable ones are buttons).
    expect(headButtons().length).toBeGreaterThan(0);
    // The toolbar's sort button shows only in the card form: hidden by default, shown by the narrow container.
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(dir, "transactions.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toMatch(/\.tx-sort \{ display: none; \}/);
    expect(css).toContain(
      `@container (max-width: ${layout["table-stack-below"] - 1}px) { .tx-sort { display: contents; } }`,
    );
    // The menu opens from the keyboard, the arrows move over its items, Escape closes it and returns the focus.
    const sort = within(bar).getByRole("button", { name: "Сортування", hidden: true });
    sort.focus();
    fireEvent.keyDown(sort, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu", { name: "Сортування" });
    const items = within(menu).getAllByRole("menuitemcheckbox");
    expect(items.length).toBeGreaterThan(1);
    const first = document.activeElement as HTMLElement;
    expect(menu.contains(first)).toBe(true);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).not.toBe(first);
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Сортування" })).toBeNull());
    expect(document.activeElement).toBe(sort);
  });

  it("DAT-01@poc FR 1: the list of transactions is drawn by the shared CMP-26 Table — one semantic table «Транзакції» in its frame, th scope=col, every cell named by its column for the card form", async () => {
    open();
    await loaded();
    expect(table().classList.contains("ws-dtable-wrap")).toBe(true);
    const grid = screen.getByRole("table", { name: "Транзакції" });
    expect(table().contains(grid)).toBe(true);
    expect(grid.classList.contains("ws-dtable")).toBe(true);
    expect(grid.closest(".ws-dtable-frame")).not.toBeNull();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect([...grid.querySelectorAll("thead th")].every((th) => th.getAttribute("scope") === "col")).toBe(
      true,
    );
    const rows = [...grid.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(25);
    expect(rows.every((r) => r.classList.contains("ws-dtable-row"))).toBe(true);
    expect(
      [...rows[0]!.querySelectorAll("td:not(.ws-dtable-select)")].map(
        (c) => (c as HTMLElement).dataset.label,
      ),
    ).toEqual(["Отримувач / платник", "Категорія", "Рахунок", "Дата і час", "Тип", "Сума"]);
    // The rows of CMP-28's own list layout are not used here.
    expect(document.querySelector(".ws-tx-row")).toBeNull();
  });

  it("FIN-03@PoC FR 13: the categories of a page come with its rows — no request per row", async () => {
    const { api } = open();
    await loaded();
    const row = screen.getByRole("link", { name: /^Мерчант 3,/ }).closest<HTMLElement>("tr")!;
    expect(row.textContent).toContain("Продукти");
    expect(api.calls.filter((c) => c.path.endsWith("/category"))).toEqual([]);
    expect(api.calls.filter((c) => c.path === "/v1/transactions")).toHaveLength(1);
  });

  it("FIN-03@poc FR 13, FIN-03@main-flows FR 8: a row shows the counterparty with its marks, the category chip («Без категорії» dashed), the account «Поточний ··4417», the date with the time under it and the signed amount on the right", async () => {
    open();
    await loaded();
    const first = screen.getByRole("link", { name: /^Сільпо,/ });
    const row = first.closest<HTMLElement>("tr")!;
    // No «Актив» column (FIN-03@poc FR 13): the row's cells are the box and the six columns.
    expect([...row.querySelectorAll("td")].map((c) => c.dataset.label ?? "box")).toEqual([
      "box",
      "Отримувач / платник",
      "Категорія",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    expect(row.querySelector(".ws-tx-category-none")?.textContent).toBe("Без категорії");
    expect(row.textContent).toContain("Поточний ··4417");
    expect(row.querySelector(".ws-tx-when")?.children.length).toBe(2);
    expect(plain(row.querySelector(".ws-row-money")?.textContent)).toContain("3 400,00 €");
    const name = first.getAttribute("aria-label")!;
    expect(name).toContain("Очікує");
    expect(name).toContain("Теги: родина");
    expect(name).toContain("є нотатка");
    expect(first.getAttribute("href")).toBe(`#/money/transactions/${txId(1)}`);
    const split = screen.getByRole("link", { name: /^Мерчант 2,/ });
    expect(plain(split.getAttribute("aria-label"))).toContain("розділено на 3 міс.");
    expect(split.closest("tr")!.textContent).toContain("Продукти");
    expect(split.closest("tr")!.textContent).toContain("Кредитна ··9021");
  });

  it("FIN-03@poc FR 13, FIN-03@poc AC 23, FIN-03@main-flows AC15: the column «Тип» before «Сума» has a type for every row: «витрата» for a debit −12,50 €, «дохід» for a credit +1 200,00 €, «переказ» for a side of a transfer (the type the list returns; no extra request)", async () => {
    const rows = [
      tx(3, { counterparty: "Кав’ярня", amount: eur("-12.50") }),
      tx(4, { counterparty: "Зарплата", amount: eur("1200.00"), type: "income", categoryId: null }),
      tx(7, {
        counterparty: "Своя картка",
        amount: eur("-1000.00"),
        oneSidedTransfer: { state: "marked", evidence: ["category-rule"] },
      }),
      tx(8, {
        counterparty: "Позначена",
        amount: eur("-50.00"),
        oneSidedTransfer: { state: "flagged", evidence: ["category-rule"] },
      }),
      tx(5, {
        counterparty: "На накопичення",
        amount: eur("-300.00"),
        transfer: {
          id: txId(950),
          counterpartId: txId(6),
          side: "outflow",
          date: "2026-10-30",
          fee: null,
          rate: null,
        },
      }),
    ];
    open(handlers(rows));
    await screen.findByRole("link", { name: /^Кав’ярня,/ });
    const tagOf = (name: RegExp) => {
      const row = screen.getByRole("link", { name }).closest<HTMLElement>("tr")!;
      const money = row.querySelector(".ws-row-money")!;
      return {
        // FIN-03@poc FR 13: the type is the cell of the column «Тип», not a label under the amount.
        tag: row.querySelector(".ws-tx-cell-type")?.textContent,
        amount: plain(money.querySelector(".ws-row-money-main")?.textContent),
        row,
      };
    };
    const spend = tagOf(/^Кав’ярня,/);
    expect(spend.tag).toBe("витрата");
    expect(spend.amount).toContain("12,50 €");
    expect(tagOf(/^Зарплата,/).tag).toBe("дохід");
    expect(tagOf(/^Зарплата,/).amount).toContain("1 200,00 €");
    const moved = tagOf(/^На накопичення,/);
    expect(moved.tag).toBe("переказ");
    // FIN-03@main-flows AC15: no badge «переказ» beside the name — the word is the column's alone.
    const nameCell = moved.row.querySelector<HTMLElement>('td[data-label="Отримувач / платник"]')!;
    expect(nameCell).toBeTruthy();
    expect(within(nameCell).queryByText("переказ")).toBeNull();
    // BUD-21@PoC FR 16 (option а): a confirmed one-sided transfer reads «переказ»; a flagged one still counts as usual.
    expect(tagOf(/^Своя картка,/).tag).toBe("переказ");
    expect(tagOf(/^Позначена,/).tag).toBe("витрата");
    // The type is not drawn by colour alone and is read with the row.
    expect(screen.getByRole("link", { name: /^Кав’ярня,/ }).getAttribute("aria-label")).toContain("витрата");
    expect(screen.getByRole("link", { name: /^Зарплата,/ }).getAttribute("aria-label")).toContain("дохід");
  });

  it("FIN-03@poc FR 13, FIN-03@poc AC 23: an inflow with an expense category is a refund — the column «Тип» and the row's name say «повернення», not «дохід»; an inflow without a category stays «дохід»", async () => {
    const rows = [
      tx(3, { counterparty: "Повернений товар", amount: eur("25.00"), type: "income" }),
      tx(4, { counterparty: "Зарплата", amount: eur("1200.00"), type: "income", categoryId: null }),
    ];
    open(handlers(rows));
    const refund = await screen.findByRole("link", { name: /^Повернений товар,/ });
    expect(refund.closest("tr")!.querySelector(".ws-tx-cell-type")?.textContent).toBe("повернення");
    expect(refund.getAttribute("aria-label")).toContain("повернення");
    expect(refund.getAttribute("aria-label")).not.toContain("дохід");
    const salary = screen.getByRole("link", { name: /^Зарплата,/ });
    expect(salary.closest("tr")!.querySelector(".ws-tx-cell-type")?.textContent).toBe("дохід");
  });

  it("FIN-03@poc FR 13: the name of a record is the counterparty, else the bank's description as it is, «Без отримувача / платника» only when both are empty; the type is no label under the amount", async () => {
    const rows = [
      tx(3, { counterparty: "ФОП Коваленко О. В.", bankDescription: "FOP KOVALENKO" }),
      tx(4, { counterparty: null, bankDescription: "NOVA POSHTA 1724" }),
      tx(5, { counterparty: null, bankDescription: null }),
      tx(6, { counterparty: "  ", bankDescription: "Переказ з картки 5375…4411" }),
    ];
    open(handlers(rows));
    await screen.findByRole("link", { name: /^ФОП Коваленко О\. В\.,/ });
    expect(screen.getByRole("link", { name: /^NOVA POSHTA 1724,/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Переказ з картки 5375…4411,/ })).toBeTruthy();
    const empty = screen.getByRole("link", { name: /^Без отримувача \/ платника,/ });
    expect(screen.getAllByRole("link", { name: /^Без отримувача \/ платника,/ })).toHaveLength(1);
    // The type is the cell of its own column; the amount cell only holds the card-form copy, hidden from readers.
    const row = empty.closest<HTMLElement>("tr")!;
    expect(row.querySelector(".ws-tx-cell-type")?.textContent).toBe("витрата");
    expect(row.querySelector(".ws-row-money .ws-tx-type:not(.ws-tx-type-card)")).toBeNull();
  });

  it("DAT-01@poc FR 3, FIN-03@poc FR 13 (sort): «Отримувач / платник» sorts by `shownName` and «Сума» by `baseAmount`; a press on a header sorts by it ascending, the next press descending; the arrow follows", async () => {
    const { lastQuery } = open();
    await loaded();
    act(() => headButton("Отримувач / платник").click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("shownName"));
    expect(headButton("Отримувач / платник").dataset.sort).toBe("asc");
    expect(spokenSort("Отримувач / платник")).toBe("ascending");
    expect(headButton("Дата і час").dataset.sort).toBe("none");
    act(() => headButton("Отримувач / платник").click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("-shownName"));
    expect(headButton("Отримувач / платник").dataset.sort).toBe("desc");
    act(() => headButton("Сума").click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("baseAmount"));
  });

  it("FIN-03@poc AC14: 42 transactions, 25 a page — one block right under the table «Рядків на сторінці 25 ˅ · 1–25 з 42 ‹ ›», «‹» unavailable; «›» opens «26–42 з 42» (FLW-19@poc FR 1)", async () => {
    const { lastQuery } = open();
    await loaded();
    const nav = screen.getByRole("navigation", { name: "Сторінки списку" });
    expect(screen.getAllByRole("navigation", { name: "Сторінки списку" }).length).toBe(1);
    expect(table().compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plain(nav.textContent)).toContain("Рядків на сторінці");
    expect(plain(nav.querySelector(".ws-pagination__range")?.textContent)).toBe("1–25 з 42");
    expect((within(nav).getByRole("combobox") as HTMLSelectElement).value).toBe("25");
    expect(
      within(nav).getByRole("button", { name: "Попередня сторінка" }).getAttribute("aria-disabled"),
    ).toBe("true");
    act(() => within(nav).getByRole("button", { name: "Наступна сторінка" }).click());
    await waitFor(() =>
      expect(plain(nav.querySelector(".ws-pagination__range")?.textContent)).toBe("26–42 з 42"),
    );
    expect(lastQuery().get("page")).toBe("2");
    expect(table().querySelectorAll("tbody tr").length).toBe(17);
  });

  it("DAT-01@poc FR 5: the page, its size, the sort and the search go to the server; the table shows what it returned, the count from it", async () => {
    const { lastQuery, lists } = open();
    await loaded();
    expect(Object.fromEntries(lastQuery())).toEqual({ page: "1", pageSize: "25", sort: "-date" });
    const nav = screen.getByRole("navigation", { name: "Сторінки списку" });
    act(() => {
      fireEvent.change(within(nav).getByRole("combobox"), { target: { value: "50" } });
    });
    await waitFor(() => expect(lastQuery().get("pageSize")).toBe("50"));
    await waitFor(() => expect(table().querySelectorAll("tbody tr").length).toBe(42));
    const before = lists().length;
    fireEvent.change(within(toolbar()).getByRole("searchbox", { name: "Пошук транзакцій" }), {
      target: { value: "Сільпо" },
    });
    await waitFor(() => expect(lastQuery().get("filter")).toBe("search.has:Сільпо"));
    expect(lastQuery().get("page")).toBe("1");
    expect(lists().length).toBe(before + 1);
    await waitFor(() => expect(table().querySelectorAll("tbody tr").length).toBe(1));
    expect(plain(screen.getByRole("toolbar").querySelector('[role="status"]')?.textContent)).toBe(
      "Знайдено 1 транзакцію",
    );
  });

  it("DAT-01@poc AC1, FR 7: on page 2 with a search and a sort, the user opens a record and comes back — the page, the scroll position, the search and the sort are restored", async () => {
    const { lastQuery } = open();
    await loaded();
    fireEvent.change(within(toolbar()).getByRole("searchbox"), { target: { value: "Мерчант" } });
    await waitFor(() => expect(lastQuery().get("filter")).toBe("search.has:Мерчант"));
    act(() => headButton("Сума").click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("baseAmount"));
    const nav = () => screen.getByRole("navigation", { name: "Сторінки списку" });
    await waitFor(() =>
      expect(
        within(nav()).getByRole("button", { name: "Наступна сторінка" }).getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    act(() => within(nav()).getByRole("button", { name: "Наступна сторінка" }).click());
    await waitFor(() => expect(lastQuery().get("page")).toBe("2"));
    Object.defineProperty(window, "scrollY", { configurable: true, value: 840 });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    const row = await screen.findByRole("link", { name: /^Мерчант 30,/ });
    go(row.getAttribute("href")!);
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Транзакція");
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
    const scrolled = vi.mocked(window.scrollTo);
    scrolled.mockClear();
    go("#/money/transactions");
    await waitFor(() => expect(screen.getByRole("link", { name: /^Мерчант 30,/ })).toBeTruthy());
    expect(lastQuery().get("page")).toBe("2");
    expect(lastQuery().get("sort")).toBe("baseAmount");
    expect(lastQuery().get("filter")).toBe("search.has:Мерчант");
    expect((within(toolbar()).getByRole("searchbox") as HTMLInputElement).value).toBe("Мерчант");
    expect(headButton("Сума").dataset.sort).toBe("asc");
    expect(plain(nav().querySelector(".ws-pagination__range")?.textContent)).toBe("26–41 з 41");
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith(0, 840));
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  });

  it("ACC-04@poc FR 2, DAT-01@poc FR 7: the search typed before the session ended is not kept for the next sign-in in the same tab", async () => {
    const first = open();
    await loaded();
    fireEvent.change(within(toolbar()).getByRole("searchbox"), { target: { value: "Мерчант 3" } });
    await waitFor(() => expect(first.lastQuery().get("filter")).toBe("search.has:Мерчант 3"));
    expect(sessionStorage.getItem("ws:list-state:transactions")).toContain("Мерчант 3");
    // The session ends (15 min idle): the sign-in screen replaces the page.
    act(() => endSession("idle"));
    cleanup();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Мерчант 3");
    // The next person signs in in the same tab and opens «Транзакції».
    const second = open();
    await loaded();
    expect((within(toolbar()).getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(second.lists().every((q) => q.get("filter") === null)).toBe(true);
  });

  it("CMP-60@poc AC2: the sort chosen survives a visit to another route and comes back with this list only — another list's saved state is untouched", async () => {
    sessionStorage.setItem("ws:list-state:accounts", '{"state":{"page":3},"scrollY":0}');
    const first = open();
    await loaded();
    act(() => headButton("Отримувач / платник").click());
    await waitFor(() => expect(first.lastQuery().get("sort")).toBe("shownName"));
    go("#/money/accounts");
    go("#/money/transactions");
    await waitFor(() => expect(headButton("Отримувач / платник").dataset.sort).toBe("asc"));
    expect(sessionStorage.getItem("ws:list-state:accounts")).toBe('{"state":{"page":3},"scrollY":0}');
  });

  // One test per stored shape: each opens the whole page once (about 170 ms idle); all seven in one test took 1.2 s
  // idle and passed the 5 s limit on a loaded CI runner, and the abandoned loop then broke the next test.
  it.each([
    { page: 0, pageSize: 25, sort: { column: "when", direction: "desc" }, search: "" },
    { page: 2, pageSize: 40, sort: { column: "when", direction: "desc" }, search: "" },
    { page: 2, pageSize: 50, sort: { column: "category", direction: "asc" }, search: "" },
    { page: 2, pageSize: 50, sort: { column: "when", direction: "up" }, search: "" },
    { page: 2, pageSize: 50, sort: { column: "when", direction: "desc" }, search: "x".repeat(201) },
    { page: "2", pageSize: 50 },
    "page 2",
  ])(
    "DAT-01@poc FR 7: a stored view of the wrong shape is not used — the list opens on page 1, 25 rows, newest first, no search (%j)",
    async (state) => {
      sessionStorage.setItem("ws:list-state:transactions", JSON.stringify({ state, scrollY: 0 }));
      const opened = open();
      await loaded();
      const q = opened.lists()[0]!;
      expect([q.get("page"), q.get("pageSize"), q.get("sort"), q.get("filter")]).toEqual([
        "1",
        "25",
        "-date",
        null,
      ]);
      expect(screen.queryByRole("alert")).toBeNull();
      cleanup();
    },
  );

  it("DAT-01@poc FR 2: one view — a table; no «Картки / Таблиця» switch", async () => {
    open();
    await loaded();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: /Картки|Таблиця/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Картки|Таблиця/ })).toBeNull();
    expect(table().querySelector("table thead")).toBeTruthy();
  });

  it("DAT-01@poc FR 8, FR 10, GRID-02@poc FR 11, AC6: the columns are fixed by the list — its own set, no «Колонки» button and no column choice; «Параметри» is not shown while it has no item (CMP-60@poc «Стани»)", async () => {
    open();
    await loaded();
    const head = table().querySelector("thead tr")!;
    expect([...head.children].filter((c) => !c.matches(".ws-dtable-select")).map(headText)).toEqual([
      "Отримувач / платник",
      "Категорія",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    expect(screen.queryByRole("button", { name: "Колонки" })).toBeNull();
    expect(within(toolbar()).queryByRole("button", { name: "Параметри" })).toBeNull();
    expect(screen.queryByText(/Колонк/)).toBeNull();
    expect(screen.queryByText("Показати оригінальні валюти")).toBeNull();
    expect(screen.queryByText(/Створити звіт/)).toBeNull();
  });
});

describe("FIN-03@poc c): header, tabs and toolbar", () => {
  it("FIN-03@poc AC 24: while the list has no parameter menu item the toolbar has no «Параметри» button, and the list parameters are not among the page header actions («Історія імпорту» and «Шаблони імпорту» only besides the add buttons; UX-09 № 32)", async () => {
    open();
    await loaded();
    expect(within(toolbar()).queryByRole("button", { name: "Параметри" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
    const header = screen.getByRole("heading", { level: 1 }).closest("header")!;
    const actions = [...header.querySelectorAll("a, button")].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent,
    );
    expect(actions).toEqual([
      "Додати дані з файлів",
      "Нова транзакція",
      "Історія імпорту",
      "Шаблони імпорту",
    ]);
    expect(actions.join()).not.toMatch(/Параметри|валют/);
  });

  it("GRID-02@main-flows FR 1, FLW-19@main-flows FR 1, UX-09@main-flows FR 3, FIN-03@main-flows FR 7, FIN-03@poc FR 21, FIN-03@main-flows AC9: the header has the secondary «Імпортувати виписку» and the tonal «Нова транзакція» (both an icon and a label), after them the icon buttons «Історія імпорту» and «Шаблони імпорту» and no «…» (CMP-61), no quiet link; under it the tabs «Транзакції» · «До розбору» · «Пари» · «Правила»; no «+ Додати» on the page (FLW-19@poc FR 1)", async () => {
    open();
    await loaded();
    const header = screen.getByRole("heading", { level: 1, name: "Транзакції" }).closest("header")!;
    const imp = within(header).getByRole("link", { name: "Додати дані з файлів" });
    expect(imp.className).toContain("ws-button");
    expect(imp.className).not.toMatch(/ws-button-(primary|tonal|quiet)/);
    expect(imp.className).toContain("ws-button-with-icon");
    expect(imp.getAttribute("href")).toBe("#/import");
    const add = within(header).getByRole("button", { name: "Нова транзакція" });
    expect(add.className).toContain("ws-button-tonal");
    expect(add.className).toContain("ws-button-with-icon");
    expect(within(header).queryByRole("button", { name: /Додати/ })).toBeNull();
    expect(header.querySelector(".app-quiet-link")).toBeNull();
    const controls = [...header.querySelectorAll("a, button")];
    expect(within(header).queryByRole("button", { name: "Ще дії" })).toBeNull();
    expect(controls.map((el) => el.getAttribute("aria-label") ?? el.textContent)).toEqual([
      "Додати дані з файлів",
      "Нова транзакція",
      "Історія імпорту",
      "Шаблони імпорту",
    ]);
    // The owner's choice (2026-12-30): the rare actions are icon buttons, no words.
    expect(controls.slice(2).map((el) => [el.className, el.textContent])).toEqual([
      ["ws-icon-button", ""],
      ["ws-icon-button", ""],
    ]);
    const tabs = within(screen.getByRole("tablist", { name: "Розділи транзакцій" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.split(" · ")[0])).toEqual([
      "Транзакції",
      "До розбору",
      "Пари",
      "Правила",
    ]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("FIN-03@poc AC22: «Історія імпорту» in the header opens «Імпорт», not the import wizard", async () => {
    open();
    await loaded();
    const header = screen.getByRole("heading", { level: 1, name: "Транзакції" }).closest("header")!;
    const link = within(header).getByRole("link", { name: "Історія імпорту" });
    expect(link.getAttribute("href")).toBe("#/money/transactions/import");
    go(link.getAttribute("href")!);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Імпорт"));
    expect(window.location.hash).toBe("#/money/transactions/import");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("FIN-03@poc AC16, FR 25: with 0 in «До розбору» the tab has its name only and the totals have no such chip; with 5 it reads «До розбору · 5» and opens the queue (FLW-19@poc FR 1)", async () => {
    open();
    await loaded();
    const tabs = screen.getByRole("tablist", { name: "Розділи транзакцій" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Транзакції", "До розбору", "Пари", "Правила"]);
    expect(document.querySelector(".tx-totals")!.textContent).not.toContain("До розбору");
    cleanup();
    const h = handlers(ALL, {
      "GET /v1/transaction-review": { status: 200, body: { count: 5 } },
      "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 3, more: false } },
    });
    open(h);
    await loaded();
    const review = await screen.findByRole("tab", { name: "До розбору · 5" });
    expect(screen.getByRole("tab", { name: "Пари · 3" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Транзакції" }).getAttribute("aria-selected")).toBe("true");
    go(review.getAttribute("href")!);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "До розбору · 5" }).getAttribute("aria-selected")).toBe("true"),
    );
    expect(window.location.hash).toBe("#/money/transactions/review");
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("FIN-03@poc FR 13: one row above the table holds the search «Пошук за отримувачем, платником, описом»; no «Колонки», no «Картки / Таблиця»; the page header has no «…» for its two rare actions (CMP-61; BUD-14@poc FR 4, UX-09 № 32: «Правила» is a tab)", async () => {
    open();
    await loaded();
    const bar = toolbar();
    expect(bar.compareDocumentPosition(table()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(bar).getByRole("searchbox", { name: "Пошук транзакцій" }).getAttribute("placeholder")).toBe(
      "Пошук за отримувачем, платником, описом",
    );
    expect(within(bar).queryByRole("button", { name: "Колонки" })).toBeNull();
    expect(within(bar).queryByRole("radiogroup")).toBeNull();
    const header = screen.getByRole("heading", { level: 1 }).closest("header")!;
    expect(within(header).queryByRole("button", { name: "Ще дії" })).toBeNull();
  });

  it("DAT-01@poc FR 5, CMP-02@ds AC26: a search longer than the 200 characters the server accepts is kept whole, said to be too long and not sent, so the list never turns into the error state", async () => {
    const first = open();
    await loaded();
    const search = within(toolbar()).getByRole("searchbox") as HTMLInputElement;
    expect(search.getAttribute("maxlength")).toBeNull();
    const long = "Мерчант 3" + "x".repeat(300);
    fireEvent.change(search, { target: { value: long } });
    expect(search.value).toBe(long);
    expect(search.getAttribute("aria-invalid")).toBe("true");
    expect(within(toolbar()).getByText(/Поле «Пошук транзакцій» задовге: 309 з 200 символів/)).toBeTruthy();
    // Longer than the search delay: the text would have gone by now.
    await act(async () => new Promise((done) => setTimeout(done, 450)));
    expect(first.lastQuery().get("filter") ?? "").not.toContain("Мерчант 3");
    fireEvent.change(search, { target: { value: "Мерчант 3" + "x".repeat(191) } });
    await waitFor(() => expect(first.lastQuery().get("filter")).toMatch(/^search\.has:Мерчант 3x+$/));
    expect(first.lastQuery().get("filter")!.length).toBe("search.has:".length + 200);
    await waitFor(() => expect(screen.getByText("Нічого не знайдено")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("FIN-03@poc c): the totals and the states of the list", () => {
  it("DAT-01@poc FR 12: «Надходження», «Списання», «Різниця» in the profile currency with signs; converted totals say so, approximate ones say «приблизно» and how many went at the nearest rate, partial ones «без N транзакцій: немає курсу»", async () => {
    const summary = {
      currency: "EUR",
      income: total("3400.00", { converted: true }),
      expense: total("-165.00", { converted: true, approximate: true, nearestRateCount: 1 }),
      difference: total("3235.00", {
        converted: true,
        approximate: true,
        nearestRateCount: 1,
        partial: true,
        noRateCount: 2,
      }),
    };
    open(handlers(ALL, { "GET /v1/transactions": listReply(ALL, summary) }));
    await loaded();
    const totals = screen.getByRole("group", { name: "Підсумки списку" });
    expect(plain(totals.textContent)).toBe(
      "Надходження +3 400,00 €Витрати −165,00 €Різниця +3 235,00 €конвертовано · у EUR за курсом на дату транзакціїприблизно · 1 транзакція за найближчим курсом · без 2 транзакцій: немає курсу",
    );
  });

  it("DAT-01@poc FR 12: no rate for any record — no total, only the mark", async () => {
    const none = total(null, { partial: true, noRateCount: 1 });
    const summary = { currency: "EUR", income: none, expense: none, difference: none };
    open(handlers(ALL, { "GET /v1/transactions": listReply(ALL, summary) }));
    await loaded();
    const totals = screen.getByRole("group", { name: "Підсумки списку" });
    expect(totals.textContent).not.toMatch(/€/);
    expect(plain(totals.textContent)).toContain("без 1 транзакції: немає курсу");
  });

  it("GRID-02@main-flows FR 1, FLW-19@main-flows AC1, FIN-03@main-flows AC1, FIN-03@poc AC19: a space without transactions — «Транзакцій ще немає» with «Додати дані з файлів» and «Додати вручну», which opens «Нова транзакція»", async () => {
    open(handlers([]));
    const empty = await screen.findByRole("region", { name: "Транзакцій ще немає" });
    expect(
      within(empty)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["Додати дані з файлів"]);
    expect(within(empty).getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe(
      "#/import",
    );
    expect(screen.queryByRole("toolbar")).toBeNull();
    act(() => within(empty).getByRole("button", { name: "Додати вручну" }).click());
    expect(screen.getByRole("dialog", { name: "Нова транзакція" })).toBeTruthy();
  });

  it("FIN-03@poc «Стани інтерфейсу»: nothing found — «Нічого не знайдено» with the hint; clearing the search brings the whole list back (no button in the state: DS-03@poc AC6)", async () => {
    const { lastQuery } = open();
    await loaded();
    fireEvent.change(within(toolbar()).getByRole("searchbox"), { target: { value: "ikea" } });
    const none = await screen.findByRole("region", { name: "Нічого не знайдено" });
    expect(none.textContent).toContain("Немає транзакцій «ikea». Спробуйте змінити або скинути фільтри.");
    expect(screen.getByRole("toolbar")).toBeTruthy();
    expect(within(none).queryAllByRole("button")).toEqual([]);
    fireEvent.change(within(toolbar()).getByRole("searchbox"), { target: { value: "" } });
    await waitFor(() => expect(lastQuery().get("filter")).toBeNull());
    await loaded();
    expect((within(toolbar()).getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });

  it("CMP-22@poc, Е-5 rule 5: the skeleton of the list repeats the loaded page — totals strip, table header and the 25 rows of a page under the toolbar, one «Завантаження» announcement, shapes hidden from screen readers", async () => {
    const h = handlers(ALL, { "GET /v1/transactions": () => new Promise<Reply>(() => undefined) });
    open(h);
    const region = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".tx-skeleton");
      expect(el).toBeTruthy();
      return el!;
    });
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(within(region).getAllByRole("status")).toHaveLength(1);
    await waitFor(() => expect(within(region).getByRole("status").textContent).toBe("Завантаження"));
    expect(region.querySelectorAll(".tx-skeleton-totals .ws-skeleton")).toHaveLength(3);
    expect(region.querySelector(".tx-skeleton-head")).toBeTruthy();
    expect(region.querySelectorAll(".ws-skeleton-row")).toHaveLength(25);
    expect(region.querySelectorAll("[aria-hidden='true']").length).toBeGreaterThanOrEqual(3);
    // The toolbar stays above it, as on the loaded page.
    expect(screen.getByRole("toolbar")).toBeTruthy();
  });

  it("FIN-03@poc «Стани інтерфейсу»: loading — skeleton rows under the toolbar, no spinner; an error — «Не вдалося завантажити транзакції», «Спробувати ще раз» and the support code, and the retry loads again and replaces the error with the list without a reload (CMP-24@poc AC4)", async () => {
    let answer: Reply | null = null;
    let release: (r: Reply) => void = () => undefined;
    const h = handlers(ALL, {
      "GET /v1/transactions": () =>
        answer ??
        new Promise<Reply>((resolve) => {
          release = resolve;
        }),
    });
    open(h);
    await waitFor(() =>
      expect(document.querySelector(".tx-table .ws-skeleton, .tx-table [aria-busy='true']")).toBeTruthy(),
    );
    expect(screen.getByRole("toolbar")).toBeTruthy();
    expect(document.querySelector("[role='progressbar']")).toBeNull();
    await act(async () => release(problem(500, "INTERNAL")));
    const error = await findLoadError();
    expect(error.textContent).toContain("✕ Помилка");
    expect(error.textContent).toContain("Не вдалося завантажити транзакції.");
    expect(error.textContent).toContain(`Код: ${SUPPORT_ID}`);
    answer = listReply(ALL)(
      { method: "GET", path: "/v1/transactions", origin: "", body: undefined },
      new URL("http://localhost/v1/transactions"),
    );
    act(() => within(error).getByRole("button", { name: "Спробувати ще раз" }).click());
    await loaded();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("✕ Помилка")).toBeNull();
  });
});

describe("GRID-02@poc the layout of «Транзакції» on Expanded", () => {
  it("GRID-02@poc FR 3, AC1: header | the tabs | the filters | the list on the whole width — no panel beside the list", async () => {
    open();
    await loaded();
    const h1 = screen.getByRole("heading", { level: 1, name: "Транзакції" });
    const head = h1.closest<HTMLElement>("header")!;
    const tabs = screen.getByRole("tablist", { name: "Розділи транзакцій" });
    const list = table().closest<HTMLElement>(".tx-list")!;
    const before = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(before(head, tabs)).toBe(true);
    expect(before(tabs, list)).toBe(true);
    // The filters lead the list (the toolbar with «Фільтри»), the table follows them.
    expect(list.firstElementChild).toBe(toolbar().parentElement);
    expect(within(toolbar()).getByRole("button", { name: /^Фільтри/ })).toBeTruthy();
    expect(before(toolbar(), table())).toBe(true);
    // One column: the list is not split with a side panel, and its grid has no column template.
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.querySelector(".tx-detail, .txd-panel, aside")).toBeNull();
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(dir, "transactions.css"), "utf8").replace(/\s+/g, " ");
    expect(css.match(/\.tx-list \{[^}]*\}/)![0]).not.toContain("grid-template-columns");
  });
});

describe("GRID-02@poc the table of «Транзакції» on narrow containers", () => {
  it("GRID-02@poc FR 7, AC2: the table is the container of its rows, and below 520 px of that container a row is a card — the header leaves the layout, the row wraps, nothing scrolls sideways", async () => {
    open();
    await loaded();
    // DAT-01@poc FR 1: the list is the shared CMP-26 Table; its wrapper is the container, not the `flat` variant.
    expect(table().classList.contains("ws-dtable-wrap")).toBe(true);
    expect(table().classList.contains("ws-dtable-wrap--flat")).toBe(false);
    const dir = dirname(fileURLToPath(import.meta.url));
    const ui = readFileSync(join(dir, "../../../../packages/ui/src/styles/components.css"), "utf8").replace(
      /\s+/g,
      " ",
    );
    expect(ui).toContain(".ws-dtable-wrap { container-type: inline-size;");
    const card = ".ws-dtable-wrap:not(.ws-dtable-wrap--flat) .ws-dtable";
    const narrow = ui.slice(
      ui.indexOf(`@container (max-width: ${layout["table-stack-below"] - 1}px) { ${card} thead {`),
    );
    // The header leaves the layout and the row wraps into a card of «name — value» lines.
    expect(narrow).toContain(`${card} thead { position: absolute;`);
    expect(narrow).toContain(`${card} tr, ${card} td { display: block; }`);
    expect(narrow).toContain(
      `${card} td { display: grid; grid-template-columns: minmax(0, 38fr) minmax(0, 62fr);`,
    );
    // The threshold is the container's, not a window media query; the wide form still has its fixed columns.
    expect(ui).not.toMatch(/@media \(max-width: \d+px\) \{ \.ws-dtable/);
    expect(ui).toContain(".ws-dtable { inline-size: 100%; table-layout: fixed;");
    expect(table().style.overflowX).toBe("");
    expect(ui.match(/\.ws-dtable-frame \{[^}]*\}/)![0]).toContain("overflow: hidden");
  });
});

describe("GRID-02@poc the sort button of «Транзакції» in the card form", () => {
  const sortButton = () => within(toolbar()).getByRole("button", { name: "Сортування" });

  it("GRID-02@poc AC 7: the toolbar has a «Сортування» menu button whose options are the sortable headers; the card form's container query is what shows it (CSS, not JS), and the table form has no such button", async () => {
    open();
    await loaded();
    const button = sortButton();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    act(() => button.click());
    const menu = screen.getByRole("menu", { name: "Сортування" });
    expect(
      within(menu)
        .getAllByRole("menuitemcheckbox")
        .map((i) => i.textContent),
    ).toEqual(
      headButtons().map((b) => document.getElementById(b.getAttribute("aria-describedby")!)!.textContent),
    );
    cleanup();
    // The button hides in the table form and shows below 520 px of the container, in the same query as the cards.
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(dir, "transactions.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toMatch(/\.tx-list \{[^}]*container-type: inline-size/);
    expect(css).toContain(".tx-sort { display: none; }");
    // The CMP-26 Table's container is as wide as .tx-list: the same `table-stack-below − 1` where its rows turn into cards.
    expect(css).toContain(
      `@container (max-width: ${layout["table-stack-below"] - 1}px) { .tx-sort { display: contents; } }`,
    );
    expect(css).not.toMatch(/@media[^{]*\{[^}]*\.tx-sort/);
  });

  it("GRID-02@poc AC 7: a menu option sorts like the header — the first pick ascending, the same again descending; the menu closes and the focus returns to the button", async () => {
    const { lastQuery } = open();
    await loaded();
    act(() => sortButton().click());
    act(() => screen.getByRole("menuitemcheckbox", { name: "Сортувати за: отримувач / платник" }).click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("shownName"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(sortButton());
    expect(headButton("Отримувач / платник").dataset.sort).toBe("asc");
    act(() => sortButton().click());
    const active = screen.getByRole("menuitemcheckbox", { name: "Сортувати за: отримувач / платник" });
    expect(active.getAttribute("aria-checked")).toBe("true");
    act(() => active.click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("-shownName"));
  });

  it("GRID-02@poc AC 7: the menu opens from the keyboard, the arrow moves between the options, Esc closes it and the focus returns to the button", async () => {
    open();
    await loaded();
    const button = sortButton();
    button.focus();
    // jsdom has no default action for Enter on a button; a browser turns it into this click (checked in Chromium).
    fireEvent.keyDown(button, { key: "Enter" });
    act(() => button.click());
    const items = within(screen.getByRole("menu", { name: "Сортування" })).getAllByRole("menuitemcheckbox");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe("GRID-02@poc the «Гроші» section: root, menu and tabs", () => {
  const navPages = () =>
    [...document.querySelectorAll(".ws-nav-page")].map(
      (e) => e.querySelector(".ws-nav-label")!.firstChild!.textContent,
    );

  it("GRID-02@poc FR 12, FR 13, AC5, AC8: the section opens «Транзакції»; with 0 in the queue and 2 pair proposals the menu lists «Транзакції» (no counter), «Рахунки» and «Імпорт», the tabs «Транзакції», «До розбору» and «Пари · 2»", async () => {
    const h = handlers(ALL, {
      "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 2, more: false } },
    });
    const api = fakeApi(h);
    renderAt("#/money", api.client);
    // Entering the section for the first time in the session opens its root.
    expect(window.location.hash).toBe("#/money/transactions");
    await loaded();
    // UX-09@ds FR 2, FR 6: the row lists the pages of the current section; «Імпорт» is one of them (owner, 2026-12-30).
    expect(navPages()).toEqual(["Транзакції", "Рахунки", "Імпорт"]);
    expect(document.querySelector(".ws-nav-page .ws-nav-badge")).toBeNull();
    const tabs = within(screen.getByRole("tablist", { name: "Розділи транзакцій" })).getAllByRole("tab");
    await waitFor(() =>
      expect(tabs.map((t) => t.textContent)).toEqual(["Транзакції", "До розбору", "Пари · 2", "Правила"]),
    );
  });

  it("GRID-02@poc FR 12, FR 13, AC5: with 5 in the queue the counter «5» is beside «Транзакції» and in the tab; the badge is plain muted text, never amber", async () => {
    const h = handlers(ALL, { "GET /v1/transaction-review": { status: 200, body: { count: 5 } } });
    open(h);
    await loaded();
    const link = await screen.findByRole("link", { name: /^Транзакції,\s5\sдо\sрозбору$/ });
    expect(link.querySelector(".ws-nav-badge")!.textContent).toBe("5");
    expect(screen.getByRole("tab", { name: "До розбору · 5" })).toBeTruthy();
    const dir = dirname(fileURLToPath(import.meta.url));
    const shell = cssDeclarations(
      readFileSync(join(dir, "../../../../packages/ui/src/styles/shell.css"), "utf8"),
    );
    const badge = shell.filter((d) => d.selector === ".ws-nav-badge" && d.atRules.length === 0);
    expect(badge.find((d) => d.property === "color")?.value).toBe("var(--ws-ink-muted)");
    expect(badge.some((d) => d.value.includes("accent"))).toBe(false);
    expect(badge.some((d) => d.property === "background" || d.property === "border")).toBe(false);
  });
});

describe("UX-09@poc FR 3: the page tabs of «Гроші → Транзакції»", () => {
  it("UX-09@poc FR 3: the tabs «Транзакції · До розбору · N · Пари · N» switch the sub-pages of the section in the one page-tabs control, and the section navigation is not tabs (FLW-19@poc FR 1)", async () => {
    const h = handlers(ALL, {
      "GET /v1/transaction-review": { status: 200, body: { count: 5 } },
      "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 3, more: false } },
    });
    open(h);
    await loaded();
    const list = await screen.findByRole("tablist", { name: "Розділи транзакцій" });
    await screen.findByRole("tab", { name: "До розбору · 5" });
    expect(
      within(list)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Транзакції", "До розбору · 5", "Пари · 3", "Правила"]);
    expect(list.className).toBe("ws-page-tabs");
    // The tabs stay inside the section: each goes to a sub-page of «Транзакції» (its own address), never to another section.
    for (const tab of within(list).getAllByRole("tab"))
      expect(tab.getAttribute("href")).toMatch(/^#\/money\/transactions/);
    // The move between sections is the navigation of links, not tabs.
    const nav = screen.getByRole("navigation", { name: "Основна навігація" });
    expect(within(nav).queryAllByRole("tab")).toHaveLength(0);
    expect(nav.querySelector(".ws-page-tabs")).toBeNull();
  });
});

describe("CMP-60@poc AC3: «Параметри» of «Транзакції» in the PoC", () => {
  it("CMP-60@poc AC3: the list has no «Показати оригінальні валюти» and no «Скоро» at all — the toolbar has no «Параметри» to open, no menu item anywhere in the page, and the amount column keeps the amount in the transaction's own currency (no switch)", async () => {
    open();
    await loaded();
    expect(within(toolbar()).queryByRole("button", { name: "Параметри" })).toBeNull();
    expect(screen.queryByText("Показати оригінальні валюти")).toBeNull();
    expect(screen.queryAllByRole("menuitemcheckbox", { name: /валют/i })).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Скоро|Show original currencies/);
    expect(toolbar().textContent).not.toMatch(/Скоро/);
  });
});

describe("CMP-62@poc the sort of «Транзакції»: «Сума», «Від більшої» in the table and in the cards, kept per user", () => {
  /** The fake server sorts by the `sort` of the query, as the real one does (signed amount). */
  const sorting = () => {
    const base = listReply(ALL);
    return handlers(ALL, {
      "GET /v1/transactions": (call: Call, url: URL) => {
        const sort = url.searchParams.get("sort") ?? "-date";
        const reply = base(call, url) as Reply & { body: { items: ReturnType<typeof tx>[] } };
        if (sort.endsWith("baseAmount")) {
          const dir = sort.startsWith("-") ? -1 : 1;
          const value = (r: ReturnType<typeof tx>) => Number(r.amount.amount);
          reply.body.items = ALL.slice()
            .sort((a, b) => dir * (value(a) - value(b)))
            .slice(0, 25);
        } else reply.body.items = ALL.slice().reverse().slice(0, 25); // the newest first: not by amount
        return reply;
      },
    });
  };
  const sorting_ = (session: { status: number; body: unknown }) => ({
    ...sorting(),
    "GET /v1/session": session,
  });
  /** The row names top to bottom (the name is the start of each row link's label). */
  const shownNames = () =>
    within(table())
      .getAllByRole("link", { name: /^(Мерчант \d+|Сільпо),/ })
      .map((link) => link.getAttribute("aria-label")!.split(",")[0]);
  /** The order the server gives for amount from the larger: the income, then -2.50, -3.50 … */
  const LARGER_FIRST = ["Сільпо", ...Array.from({ length: 24 }, (_, i) => `Мерчант ${i + 2}`)];
  const sortButton = () => within(toolbar()).getByRole("button", { name: "Сортування" });

  it("CMP-62@poc AC1: choosing «Сума» and then the same again lists the rows from the larger amount to the smaller, the button gets the dot, and the reader hears the new order", async () => {
    const { lastQuery } = open(sorting());
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    // The default sort is the newest first: the amounts are not in order and the button has no dot.
    expect(shownNames()).not.toEqual(LARGER_FIRST);
    expect(screen.queryByTestId("sort-dot")).toBeNull();
    act(() => sortButton().click());
    act(() => screen.getByRole("menuitemcheckbox", { name: "Сортувати за: сума" }).click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("baseAmount"));
    act(() => sortButton().click());
    act(() => screen.getByRole("menuitemcheckbox", { name: "Сортувати за: сума" }).click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("-baseAmount"));
    await waitFor(() => expect(shownNames()).toEqual(LARGER_FIRST));
    expect(screen.getByTestId("sort-dot")).toBeTruthy();
    expect(screen.getByTestId("sort-announcement").textContent).toBe("Відсортовано за сумою, за спаданням");
  });

  it('CMP-62@poc AC2: the card form\'s sort menu sets «Сума» from the larger, and the table headings show the same — «Сума» highlighted, `aria-sort="descending"`, no other column sorted, and the button is only for the card form (CSS, not JS)', async () => {
    const { lastQuery } = open(sorting());
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    const pick = async () => {
      act(() => sortButton().click());
      act(() => screen.getByRole("menuitemcheckbox", { name: "Сортувати за: сума" }).click());
    };
    await pick();
    await waitFor(() => expect(lastQuery().get("sort")).toBe("baseAmount"));
    await pick();
    await waitFor(() => expect(lastQuery().get("sort")).toBe("-baseAmount"));
    await waitFor(() => expect(spokenSort("Сума")).toBe("descending"));
    expect(headButton("Сума").dataset.sort).toBe("desc");
    expect(spokenSort("Дата і час")).not.toBe("descending");
    expect(headButton("Дата і час").dataset.sort).toBe("none");
    expect(shownNames()).toEqual(LARGER_FIRST);
    expect(screen.queryByRole("menu")).toBeNull();
    // In the table form the button is not shown: only the container query (not JS) switches it.
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(dir, "transactions.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toContain(".tx-sort { display: none; }");
  });

  const SESSION = (email: string) => ({ status: 200, body: { name: "Тест", email } });
  const sortKeys = () => Object.keys(localStorage).filter((k) => k.startsWith("ws:sort:"));
  const pickAmountTwice = async (lastQuery: () => URLSearchParams) => {
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    act(() => headButton("Сума").click());
    act(() => headButton("Сума").click());
    await waitFor(() => expect(lastQuery().get("sort")).toBe("-baseAmount"));
  };

  it("CMP-62@poc AC3: the sort the user chose is kept in localStorage and is there the next day, in a new tab session, for the same user", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
    try {
      const first = open(sorting_(SESSION("ada@example.test")));
      await pickAmountTwice(first.lastQuery);
      expect(sortKeys()).toHaveLength(1);
      // The key holds a hash, never the address.
      expect(sortKeys()[0]).not.toContain("ada");
      cleanup();
      sessionStorage.clear();
      vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
      const next = open(sorting_(SESSION("ada@example.test")));
      await waitFor(() => expect(next.lastQuery().get("sort")).toBe("-baseAmount"));
      await waitFor(() => expect(spokenSort("Сума")).toBe("descending"));
      expect(screen.getByTestId("sort-dot")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("CMP-62@poc AC3: another user on the same browser starts from the default sort and never gets the first user's sort", async () => {
    const first = open(sorting_(SESSION("ada@example.test")));
    await pickAmountTwice(first.lastQuery);
    cleanup();
    sessionStorage.clear();
    const other = open(sorting_(SESSION("bob@example.test")));
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    expect(other.lastQuery().get("sort")).toBe("-date");
    expect(screen.queryByTestId("sort-dot")).toBeNull();
    // The first user's own choice is still there for them.
    cleanup();
    sessionStorage.clear();
    const again = open(sorting_(SESSION("ada@example.test")));
    await waitFor(() => expect(again.lastQuery().get("sort")).toBe("-baseAmount"));
  });

  it("CMP-62@poc AC3: when localStorage throws, sorting still works for the visit and nothing breaks", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const { lastQuery } = open(sorting_(SESSION("ada@example.test")));
    await pickAmountTwice(lastQuery);
    expect(spokenSort("Сума")).toBe("descending");
  });

  it("CMP-62@poc AC3: a saved value of another shape is ignored and the list starts from the default sort", async () => {
    open(sorting_(SESSION("ada@example.test")));
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    act(() => headButton("Сума").click());
    await waitFor(() => expect(sortKeys()).toHaveLength(1));
    const key = sortKeys()[0]!;
    cleanup();
    sessionStorage.clear();
    localStorage.setItem(key, '{"column":"secret","direction":"up"}');
    const again = open(sorting_(SESSION("ada@example.test")));
    await waitFor(() => expect(shownNames()).toHaveLength(25));
    expect(again.lastQuery().get("sort")).toBe("-date");
  });
});

describe("BUD-21@main-flows AC19: «Транзакції» after a table with a breakdown was applied", () => {
  it("BUD-21@main-flows AC19: transactions of the accounts «Моно» and «Готівка» show both accounts and the categories «з файлу» on every row", async () => {
    const rows = Array.from({ length: 6 }, (_, i) =>
      tx(i + 1, { counterparty: `Рядок таблиці ${i + 1}`, source: "import", categoryId: FOOD }),
    );
    const h = handlers(rows, {
      "GET /v1/accounts": {
        status: 200,
        body: {
          items: [account(ACC, "Моно", "4417"), account(ACC2, "Готівка", "9021")],
          nextCursor: null,
        },
      },
    });
    open(h);
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Рядок таблиці 3,/ }).length).toBe(1));
    const accounts = new Set<string>();
    for (const r of rows) {
      const row = screen
        .getByRole("link", { name: new RegExp(`^Рядок таблиці ${r.counterparty.slice(-1)},`) })
        .closest<HTMLElement>("tr")!;
      await waitFor(() => expect(row.textContent).toContain("Продукти"));
      expect(row.querySelector(".ws-tx-category-none")).toBeNull();
      accounts.add(
        row.querySelector<HTMLElement>('td[data-label="Рахунок"]')!.textContent!.replace(/\s+/g, " ").trim(),
      );
    }
    expect([...accounts].sort()).toEqual(["Готівка ··9021", "Моно ··4417"]);
    // The rules wait for the screen «Правила з вашої історії»: «Транзакції» holds no rule of its own.
    expect(screen.queryByText("з історії")).toBeNull();
  });
});

describe("FIN-03@poc FR 13, guide 3.6: the totals say for which period and accounts", () => {
  const scope = () => plain(document.querySelector(".tx-totals-scope")!.textContent);
  // The fake list answers a filtered request with the same rows: only the words of the filter are under test.
  const show = async (hash = "#/money/transactions") => {
    const h = handlers(ALL, {
      "GET /v1/transactions": (call: Call, url: URL) => {
        if (!url.searchParams.get("filter")?.startsWith("search.")) url.searchParams.delete("filter");
        return listReply(ALL)(call, url);
      },
    });
    renderAt(hash, fakeApi(h).client);
    await loaded();
  };

  it("FIN-03@poc FR 13: without filters — «за весь час» and «усі рахунки»", async () => {
    await show();
    expect(scope()).toBe("Підсумки за весь час · усі рахунки");
  });

  it("FIN-03@poc FR 13: an account filter names the account", async () => {
    await show(`#/money/transactions?account=${ACC}`);
    await waitFor(() => expect(scope()).toMatch(/^Підсумки за весь час · рахунок: Поточний/));
  });

  it("FIN-03@poc FR 13: a period filter names its dates", async () => {
    await show("#/money/transactions?from=2026-10-01&to=2026-10-31");
    await waitFor(() => expect(scope()).toBe("Підсумки за 1–31 жовт. 2026 · усі рахунки"));
  });

  it("FIN-03@poc FR 13: a search — the totals are said to be for the found records only", async () => {
    await show();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Мерчант 3" } });
    await waitFor(() => expect(scope()).toBe("Підсумки за весь час · усі рахунки · лише знайдені записи"));
  });
});
