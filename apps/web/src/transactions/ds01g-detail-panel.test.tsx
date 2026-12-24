import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Reply,
} from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * DS-01@poc AC20 (row 21 ґ of wave 3; S-047, canvas PocMoneyTxDetail): the details of a transaction open from a row of
 * «Транзакції» as a panel on the right with «×» and its own scrolling, and the list stays visible. Synthetic data only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "transactionDetail.css"), "utf8");
const ACC = "00000000-0000-4000-8000-000000000001";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const TX = "00000000-0000-4000-8000-0000000000aa";

function tx(over: Record<string, unknown> = {}) {
  return {
    id: TX,
    accountId: ACC,
    amount: { amount: "-42.80", currency: "EUR" },
    type: "expense",
    date: "2026-11-02",
    counterparty: "Сільпо",
    description: "Продукти на тиждень",
    status: "posted",
    source: "manual",
    hidden: false,
    split: null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: [],
    review: null,
    version: 1,
    recordedAt: "2026-11-02T09:14:00Z",
    ...over,
  };
}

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

const ACCOUNT = {
  id: ACC,
  kind: "current",
  group: "cash",
  name: "Поточний",
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: { total: { amount: "1.00", currency: "EUR" }, approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
};

const LIST = "#/money/transactions";
const OTHER_TX = "00000000-0000-4000-8000-0000000000bb";
const summary = Object.fromEntries(
  ["income", "expense", "difference"].map((k) => [
    k,
    {
      total: null,
      converted: false,
      approximate: false,
      nearestRateCount: 0,
      partial: false,
      noRateCount: 0,
    },
  ]),
);
const rows = () => [
  tx({ source: "import" }),
  tx({ id: OTHER_TX, counterparty: "Uklon", description: "Поїздка", source: "import" }),
];

type Handlers = Record<string, Reply | (() => Reply | Promise<Reply>)>;
function handlers(over: Handlers = {}): Handlers {
  return {
    "GET /v1/transactions": {
      status: 200,
      body: { items: rows(), page: 1, pageSize: 25, count: 2, from: 1, to: 2, summary },
    },
    [`GET /v1/transactions/${TX}`]: { status: 200, body: rows()[0] },
    [`GET /v1/transactions/${OTHER_TX}`]: { status: 200, body: rows()[1] },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "merchant" },
    },
    [`GET /v1/transactions/${OTHER_TX}/category`]: {
      status: 200,
      body: { transactionId: OTHER_TX, categoryId: FOOD, source: "merchant" },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    ...over,
  };
}

function open(over: Handlers = {}) {
  const api = fakeApi(handlers(over));
  renderAt(LIST, api.client);
  return api;
}
const rowLink = (name: string) => screen.findByRole("link", { name: new RegExp(`^${name},`) });
const panel = () => screen.getByRole("complementary");
async function openRow(name = "Сільпо") {
  const link = await rowLink(name);
  await act(async () => link.click());
  await screen.findByRole("heading", { level: 2, name });
  return link;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

vi.setConfig({ testTimeout: 20000 });

describe("DS-01@poc AC20: the details of a transaction as a side panel of the list", () => {
  it("DS-01@poc AC20: a click on a row opens its details in a panel on the right named after the counterparty, with «×»; the list stays on screen and the address stays the list's", async () => {
    open();
    await openRow();
    const aside = panel();
    expect(aside.getAttribute("aria-label")).toBe("Сільпо");
    expect(within(aside).getByRole("button", { name: "Закрити" })).toBeTruthy();
    // The page keeps its own heading; the panel's is one level below it.
    expect(screen.getByRole("heading", { level: 1, name: "Транзакції" })).toBeTruthy();
    // The list is still there with its rows, the panel beside it in the same grid.
    expect(screen.getByRole("link", { name: /^Uklon,/ })).toBeTruthy();
    const split = aside.parentElement!;
    expect(split.className).toBe("tx-split");
    expect(split.querySelector(".tx-list")).not.toBeNull();
    expect(window.location.hash).toBe(LIST);
    // The details are the card of S-047: the category and the bank's own words.
    expect(within(aside).getByText("Продукти на тиждень")).toBeTruthy();
  });

  it("DS-01@poc AC20: the panel has its own scrolling — the full window height and `overflow-y: auto` (owner 2026-12-10, note 30) — and sits beside the list from 1280 px", () => {
    expect(css).toMatch(/\.txd-panel \{[^}]*overflow-y: auto;/);
    expect(css).toMatch(/\.txd-panel \{[^}]*position: fixed;/);
    expect(css).toMatch(/\.txd-panel \{[^}]*inset-block: 0;/);
    // Above the sticky top menu, whose actions move left of the panel.
    expect(css).toMatch(/\.txd-panel \{[^}]*z-index: var\(--ws-layer-drawer\);/);
    expect(css).toMatch(/\.ws-shell:has\(\.txd-panel\) \.ws-header \{\s*padding-inline-end: calc\(28rem/);
    expect(css).toMatch(/\.tx-split\[data-panel\] \{\s*grid-template-columns: minmax\(0, 1fr\) 28rem;/);
  });

  it("UX-09@ds FR 16, CMP-69@ds FR 5: the heading of the detail page sticks below the top menu; in the panel, which scrolls by itself, at its top", () => {
    expect(css).toMatch(/\.txd-head \{[^}]*inset-block-start: var\(--ws-shell-sticky-top\);/);
    expect(css).toMatch(/\.txd-panel \.txd-head \{\s*inset-block-start: 0;/);
  });

  it("UX-09@ds FR 16, CMP-69@ds FR 5: the panel of the selected pairs sticks below the top menu, not under it", () => {
    const pairs = readFileSync(join(dir, "pairs.css"), "utf8");
    expect(pairs).toMatch(
      /\.pairs-selection \{[^}]*top: calc\(var\(--ws-shell-sticky-top\) \+ var\(--ws-space-2\)\);/,
    );
  });

  it("UX-09@ds FR 17, AC14: beside the open panel the header closes its gaps and keeps «+ Додати» as an icon with its name, so the space block fits at 1280 px", () => {
    expect(css).toMatch(/\.ws-shell:has\(\.txd-panel\) \.ws-header \{[^}]*gap: var\(--ws-space-4\);/);
    expect(css).toMatch(/\.ws-shell:has\(\.txd-panel\) \.ws-nav-list \{\s*gap: var\(--ws-space-4\);/);
    expect(css).toMatch(
      /\.ws-shell:has\(\.txd-panel\) \.ws-nav-add span:last-child \{[^}]*clip-path: inset\(50%\);/,
    );
  });

  it("DS-01@poc AC20: «×» closes the panel and the focus returns to the row that was opened", async () => {
    open();
    const link = await openRow();
    await waitFor(() => expect(document.activeElement).toBe(panel()));
    await act(async () => within(panel()).getByRole("button", { name: "Закрити" }).click());
    expect(screen.queryByRole("complementary")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: /^Сільпо,/ })));
    expect(document.activeElement).toBe(link.ownerDocument.activeElement);
    expect(screen.getByRole("link", { name: /^Uklon,/ })).toBeTruthy();
  });

  it("DS-01@poc AC20: Esc closes the panel and returns the focus to its row; a click on another row changes the panel and moves the focus into it", async () => {
    open();
    await openRow("Сільпо");
    await openRow("Uklon");
    expect(panel().getAttribute("aria-label")).toBe("Uklon");
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(panel()));
    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: /^Uklon,/ })));
  });

  it("DS-01@poc AC20: Esc inside an open menu «Ще дії» closes the menu only; the panel stays", async () => {
    open();
    await openRow();
    const more = within(panel()).getByRole("button", { name: "Ще дії" });
    await act(async () => more.click());
    const menu = screen.getByRole("menu", { name: "Ще дії" });
    fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("complementary")).toBeTruthy();
  });

  it("DS-01@poc AC20: a click with Ctrl or the middle button keeps the row's link as a link — no panel opens", async () => {
    open();
    const link = await rowLink("Сільпо");
    // The browser would open a new tab here; jsdom would follow the hash, so the follow is stopped.
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("click", stop);
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { button: 1 });
    document.removeEventListener("click", stop);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("DS-01@poc AC20: a panel that cannot load says so with «Спробувати ще раз» and the code, and still closes with «×»", async () => {
    let fail = true;
    open({
      [`GET /v1/transactions/${TX}`]: () =>
        fail ? problem(503, "INTERNAL") : { status: 200, body: rows()[0] },
    });
    const link = await rowLink("Сільпо");
    await act(async () => link.click());
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText(
      "Не вдалося завантажити транзакцію. Перевірте з’єднання та спробуйте ще раз.",
    );
    expect(plain(aside.textContent)).toContain(SUPPORT_ID);
    fail = false;
    await act(async () => within(aside).getByRole("button", { name: "Спробувати ще раз" }).click());
    await within(panel()).findByText("Продукти на тиждень");
    await act(async () => within(panel()).getByRole("button", { name: "Закрити" }).click());
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("DS-01@poc AC20: a transaction that is gone says so in the panel and the list is not replaced", async () => {
    open({
      [`GET /v1/transactions/${TX}`]: problem(404, "NOT_FOUND"),
    });
    const link = await rowLink("Сільпо");
    await act(async () => link.click());
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Цієї транзакції вже немає. Закрийте панель і оновіть список.");
    expect(screen.getByRole("link", { name: /^Uklon,/ })).toBeTruthy();
  });

  it("DS-01@poc AC11: «Змінити категорію» in «Дії з вибраними» stays a menu item with its text, and the row has no pencil for it", async () => {
    open();
    await rowLink("Сільпо");
    fireEvent.click(screen.getByRole("checkbox", { name: "Вибрати Сільпо" }));
    const bar = await screen.findByRole("toolbar", { name: "Дії з вибраними записами" });
    await act(async () => within(bar).getByRole("button", { name: "Дії з вибраними" }).click());
    const item = screen.getByRole("menuitem", { name: "Змінити категорію" });
    expect(item.textContent).toBe("Змінити категорію");
    expect(screen.queryByRole("button", { name: "Змінити категорію" })).toBeNull();
  });

  it("DS-01@poc AC20 (E-4 rule 1, note 29): while the full-height panel is open the page header with its actions narrows by the panel's width, and the compact table keeps headings on one line", () => {
    // The panel stands the full window height, so the header (the actions) reserves the same 28rem as the list.
    expect(css).toMatch(
      /\.app-page-head:has\(~ \* \.tx-split\[data-panel\]\) \{[^}]*padding-inline-end: calc\(28rem \+ var\(--ws-space-4\)\);/,
    );
    expect(css).toMatch(
      /\.app-page-head:has\(~ \* \.tx-split\[data-panel\]\) \.app-page-actions \{\s*flex-wrap: nowrap;/,
    );
    expect(css).toMatch(/\.tx-split\[data-panel\] \.tx-table \.ws-dtable th \{[^}]*white-space: nowrap;/);
  });
});
