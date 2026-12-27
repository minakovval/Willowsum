import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider, createAuthClient } from "../auth/api.ts";
import { accountIdOf, accountPath, resolveRoute } from "../routing/routes.ts";
import { plain, problem, renderAt, resetAuthState, SUPPORT_ID, type Reply } from "../auth/testing.tsx";
import type { AccountDetail, AccountGoal, BalanceHistory, BalanceRange, RecurringPayment } from "./card.ts";
import { BalanceChart, BalanceChartTools } from "./BalanceChart.tsx";

/**
 * FIN-12@poc c) and GRID-02@poc — S-053 «Картка рахунку» on `GET /v1/accounts/{id}`, `GET /v1/transactions` (filtered
 * by the account), the categories and `GET /v1/recurring/payments` (canvas PocMoneyAccount and its «Тексти» board).
 * Synthetic data only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "account-card.css"), "utf8").replace(/\s+/g, " ");
const eur = (amount: string) => ({ amount, currency: "EUR" });

const ACCOUNT_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000099";
const CAT_FOOD = "00000000-0000-4000-8000-0000000000c1";
const GOAL_ID = "00000000-0000-4000-8000-0000000000d1";

function detail(over: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: ACCOUNT_ID,
    kind: "current",
    group: "cash",
    name: "Щоденний",
    institution: { name: "Ощадбанк", country: "UA" },
    number: { last4: "4417", masked: "••4417" },
    note: null,
    status: "active",
    closedOn: null,
    source: "import",
    openedOn: "2021-03-14",
    owners: [],
    currencies: [{ currency: "EUR", balance: eur("5200.00"), balanceDate: "2026-11-02", balanceSet: true }],
    adjustments: [],
    savings: null,
    deposit: null,
    creditCard: null,
    loan: null,
    ...over,
  } as AccountDetail;
}

function tx(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`,
    accountId: ACCOUNT_ID,
    amount: eur(`-${10 + i}.50`),
    type: "expense",
    date: `2026-11-${String(10 - i).padStart(2, "0")}`,
    counterparty: `Магазин ${i}`,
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
    recordedAt: "2026-11-02T10:00:00Z",
    ...over,
  };
}

function payment(over: Partial<RecurringPayment> & Pick<RecurringPayment, "name">): RecurringPayment {
  return {
    id: `p-${over.name}`,
    type: "expense",
    frequency: "month",
    expectedAmount: eur("86.40"),
    anchorDate: "2026-01-05",
    nextDate: "2026-11-05",
    endDate: null,
    categoryId: null,
    accountId: ACCOUNT_ID,
    subscription: false,
    variable: false,
    merchantId: null,
    source: "manual",
    createdOn: "2026-01-01",
    version: 1,
    holds: [],
    ...over,
  };
}

/** A goal of `GET /v1/goals` (BUD-05): only what the block «Цілі» reads is meaningful here. */
function goal(over: Partial<AccountGoal> & Pick<AccountGoal, "name">): AccountGoal {
  return {
    id: GOAL_ID,
    template: "travel",
    target: eur("1200.00"),
    targetDate: "2027-07-01",
    emergencyMonths: null,
    part: { kind: "envelope", accountId: ACCOUNT_ID, startAmount: eur("0.00"), freeBalance: eur("4900.00") },
    collected: eur("300.00"),
    progressPercent: "25.0",
    achieved: false,
    overTarget: null,
    requiredMonthly: eur("100.00"),
    overdue: false,
    pace: null,
    forecastDate: null,
    contributedThisMonth: eur("0.00"),
    canContribute: true,
    contributions: [],
    spends: [],
    createdOn: "2026-10-01",
    version: 1,
    ...over,
  } as AccountGoal;
}

/**
 * GRID-02@poc FR 16: `GET /v1/accounts/{id}/balance-history` of a period — 3 940 € three months ago, 5 200 € today:
 * «▲ 1 260,00 € · 32,0 %» as on the canvas board.
 */
function history(range: BalanceRange = "3m", over: Partial<BalanceHistory> = {}): BalanceHistory {
  return {
    range,
    from: "2026-08-02",
    to: "2026-11-02",
    step: { size: 1, unit: "day" },
    currencies: [
      {
        currency: "EUR",
        change: eur("1260.00"),
        points: [
          { date: "2026-08-02", balance: eur("3940.00") },
          { date: "2026-09-15", balance: eur("4800.00") },
          { date: "2026-10-20", balance: eur("4400.00") },
          { date: "2026-11-02", balance: eur("5200.00") },
        ],
      },
    ],
    ...over,
  };
}

const categories = {
  groups: [
    {
      id: "g1",
      systemKey: "food",
      kind: "expense",
      name: "Їжа",
      renamed: false,
      tone: colors["chart-cat-1"].light,
      categories: [
        {
          id: CAT_FOOD,
          groupId: "g1",
          systemKey: "groceries",
          kind: "expense",
          name: "Продукти",
          renamed: false,
          icon: "shopping-cart",
          color: colors["chart-cat-1"].light,
          iconTone: "white",
          essential: true,
          hidden: false,
          deletable: false,
        },
      ],
    },
  ],
};

type Handler = Reply | ((url: URL) => Reply | Promise<Reply>);

/** A fake API on the app's origin: GET handlers by path; every request URL is recorded. */
function api(over: Record<string, Handler> = {}) {
  const urls: URL[] = [];
  const handlers: Record<string, Handler> = {
    [`/v1/accounts/${ACCOUNT_ID}`]: { status: 200, body: detail() },
    "/v1/transactions": {
      status: 200,
      body: {
        items: [1, 2, 3, 4, 5, 6, 7].map((i) => tx(i)),
        page: 1,
        pageSize: 25,
        count: 28,
        from: 1,
        to: 7,
        summary: null,
      },
    },
    "/v1/categories": { status: 200, body: categories },
    "/v1/recurring/payments": {
      status: 200,
      body: {
        items: [
          payment({ name: "Садочок", expectedAmount: eur("120.00"), nextDate: "2026-11-10" }),
          payment({ name: "Квартплата" }),
          payment({ name: "Зарплата", type: "income", expectedAmount: eur("2400.00") }),
          payment({ name: "Інший рахунок", accountId: OTHER_ID }),
          payment({ name: "Завершений", nextDate: null }),
        ],
      },
    },
    "/v1/goals": { status: 200, body: { goals: [] } },
    [`/v1/accounts/${ACCOUNT_ID}/balance-history`]: (url: URL) => ({
      status: 200,
      body: history((url.searchParams.get("range") ?? "3m") as BalanceRange),
    }),
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    urls.push(url);
    let handler = request.method === "GET" ? handlers[url.pathname] : undefined;
    if (!handler && /^\/v1\/transactions\/[^/]+\/category$/.test(url.pathname))
      handler = handlers["category"] ?? {
        status: 200,
        body: { transactionId: url.pathname.split("/")[3], categoryId: CAT_FOOD, source: "manual" },
      };
    const reply = typeof handler === "function" ? await handler(url) : handler;
    if (reply === undefined || reply === "network") return new Response(null, { status: 599 });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(fetchImpl as typeof fetch), urls };
}

const at = `#/money/accounts/${ACCOUNT_ID}`;
const card = (name: string) => screen.getByRole("region", { name });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-12@poc c) S-053 «Картка рахунку»", () => {
  it("FIN-03@PoC FR 23: a transaction split by categories shows its first part on the card, as in the list, not its own category", async () => {
    const CAT_CAFE = "00000000-0000-4000-8000-0000000000c2";
    const group = categories.groups[0]!;
    const tree = {
      groups: [
        {
          ...group,
          categories: [...group.categories, { ...group.categories[0]!, id: CAT_CAFE, name: "Кафе" }],
        },
      ],
    };
    const split = {
      mode: "categories",
      needsReview: false,
      parts: [
        { categoryId: CAT_CAFE, amount: eur("-7.00") },
        { categoryId: CAT_FOOD, amount: eur("-4.50") },
      ],
    };
    renderAt(
      at,
      api({
        "/v1/categories": { status: 200, body: tree },
        "/v1/transactions": {
          status: 200,
          body: { items: [tx(1, { split })], page: 1, pageSize: 25, count: 1, from: 1, to: 1, summary: null },
        },
      }).client,
    );
    const block = await screen.findByRole("region", { name: "Транзакції" });
    expect(await within(block).findByText("Кафе")).toBeTruthy();
    expect(within(block).queryByText("Продукти")).toBeNull();
  });

  it("GRID-02@poc FR 2, AC1: header | «Баланс» 8 + «Інформація» 4 | «Транзакції» 8 + «Регулярні платежі» and «Цілі» 4 on Expanded", async () => {
    renderAt(
      at,
      api({ "/v1/goals": { status: 200, body: { goals: [goal({ name: "Відпустка" })] } } }).client,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Щоденний" })).toBeTruthy();
    await screen.findByRole("region", { name: "Цілі" });
    const regions = ["Баланс", "Інформація", "Транзакції", "Регулярні платежі", "Цілі"].map(card);
    // In this order in the document: the grid places them two by two.
    for (let i = 1; i < regions.length; i++)
      expect(
        regions[i - 1]!.compareDocumentPosition(regions[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    expect(regions.map((r) => r.className.split(" ").find((c) => c.startsWith("acard-")))).toEqual([
      "acard-balance",
      "acard-info",
      "acard-tx",
      "acard-recurring",
      "acard-goals",
    ]);
    // «Регулярні платежі» and «Цілі» share the 4 columns beside «Транзакції»: one column of the grid, stacked.
    const side = card("Регулярні платежі").parentElement!;
    expect(side.className).toBe("acard-side");
    expect(card("Цілі").parentElement).toBe(side);
    expect(side.parentElement!.className).toBe("acard-grid");
    expect(css).toContain(
      "@media (min-width: 1024px) { .acard-grid > .acard-balance, .acard-grid > .acard-tx { grid-column: span 8; } .acard-grid > .acard-info, .acard-grid > .acard-side { grid-column: span 4; }",
    );
    expect(css).toMatch(/\.acard-side \{ display: grid; gap: var\(--ws-gutter\);/);
    expect(css).toContain("grid-template-columns: repeat(var(--ws-columns), minmax(0, 1fr));");
  });

  it("FLW-17@main-flows FR 2, GRID-02@main-flows FR 2, GRID-02@main-flows AC2, DS-01@poc FR 20, S-053 heading: breadcrumbs «Гроші › Рахунки › <назва>», institution, masked number and currency, «…» with «Налаштування рахунку» instead of a gear (UX-09 № 2) and «Додати дані з файлів»; GRID-02@main-flows AC2", async () => {
    renderAt(at, api().client);
    await screen.findByRole("heading", { level: 1, name: "Щоденний" });
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(
      within(crumbs)
        .getAllByRole("listitem")
        .map((li) => plain(li.textContent)),
    ).toEqual(["Гроші", "Рахунки", "Щоденний"]);
    expect(within(crumbs).getByRole("link", { name: "Рахунки" }).getAttribute("href")).toBe(
      "#/money/accounts",
    );
    expect(screen.getByText(/Ощадбанк · ··4417 · EUR/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Налаштування рахунку" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    const gear = screen.getByRole("menuitem", { name: "Налаштування рахунку" });
    expect(gear.getAttribute("href")).toBe(`#/money/accounts/${ACCOUNT_ID}/settings`);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // FLW-17@poc FR 3: the wizard opens with this account put in.
    expect(screen.getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe(
      `#/import?account=${ACCOUNT_ID}`,
    );
    expect(document.title).toContain("Щоденний");
  });

  it("DS-01@poc FR 18, DS-01@poc AC11, GRID-02@poc FR 19: «Інформація» has the pencil «Редагувати» that opens the account settings and no text link «Змінити»", async () => {
    renderAt(at, api().client);
    const info = await screen.findByRole("region", { name: "Інформація" });
    const pencil = within(info).getByRole("link", { name: "Редагувати інформацію про рахунок" });
    expect(pencil.getAttribute("href")).toBe(`#/money/accounts/${ACCOUNT_ID}/settings`);
    fireEvent.focus(pencil);
    expect(plain((await screen.findByRole("tooltip")).textContent)).toBe("Редагувати");
    expect(within(info).queryByText("Змінити")).toBeNull();
    const facts = within(info)
      .getAllByRole("term")
      .map((dt) => [plain(dt.textContent), plain(dt.nextElementSibling?.textContent)]);
    expect(facts).toEqual([
      ["Тип", "Поточний"],
      ["Установа", "Ощадбанк"],
      ["Номер", "··4417"],
      ["Валюта", "EUR"],
      ["Джерело", "Імпорт"],
    ]);
  });

  it("DS-24@ui-base FR 1 (Е-5 rule 2, batch item 2026-12-07-08): the «Інформація» pairs are one «назва — значення» grid — dt and dd in every row, labels in one column, values from one line, a long value wraps inside the card", async () => {
    const long = `Міжнародний кооперативний банк розвитку малого бізнесу ${"Безпробілів".repeat(6)}`;
    const institution = { name: long, country: "UA" };
    renderAt(
      at,
      api({ [`/v1/accounts/${ACCOUNT_ID}`]: { status: 200, body: detail({ institution }) } }).client,
    );
    const info = await screen.findByRole("region", { name: "Інформація" });
    const list = info.querySelector("dl.acard-facts")!;
    for (const row of [...list.children]) {
      expect(row.tagName).toBe("DIV");
      expect([...row.children].map((c) => c.tagName)).toEqual(["DT", "DD"]);
      // The label does not repeat the value.
      expect(plain(row.children[1]?.textContent)).not.toContain(plain(row.children[0]?.textContent));
    }
    expect(within(info).getByText(long).tagName).toBe("DD");
    // No subtitle under «Інформація»: the heading is the card's only text outside the list.
    expect(info.querySelector(".accounts-caption")).toBeNull();
    // One grid: the same two columns for every row (as the shared template), values start-aligned, long words break.
    expect(css).toContain(
      ".acard-facts > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); column-gap: var(--ws-space-4); }",
    );
    expect(css).toContain(".acard-facts dd { min-inline-size: 0; margin: 0; overflow-wrap: anywhere; }");
    expect(css).not.toContain("text-align: end");
  });

  it("S-053 «Баланс»: the balance of its day in the account's currency; a multi-currency account lists each currency", async () => {
    const multi = detail({
      currencies: [
        { currency: "EUR", balance: eur("5200.00"), balanceDate: "2026-11-02", balanceSet: true },
        {
          currency: "UAH",
          balance: { amount: "4300.00", currency: "UAH" },
          balanceDate: "2026-11-02",
          balanceSet: true,
        },
      ],
    });
    renderAt(at, api({ [`/v1/accounts/${ACCOUNT_ID}`]: { status: 200, body: multi } }).client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    expect(plain(balance.textContent)).toContain("на 2 листопада");
    expect(plain(balance.textContent)).toContain("5 200,00 €");
    expect(plain(balance.textContent)).toContain("4 300,00 ₴");
    expect(within(screen.getByRole("region", { name: "Інформація" })).getByText("EUR, UAH")).toBeTruthy();
  });

  it("S-053 «Транзакції»: the 6 newest of the account with their categories, «6 з 28» and «Усі 28 транзакцій рахунку»", async () => {
    const fake = api();
    renderAt(at, fake.client);
    const block = await screen.findByRole("region", { name: "Транзакції" });
    await within(block).findByText("Магазин 1");
    expect(within(block).queryByText("Магазин 7")).toBeNull();
    expect(within(block).getByText("6 з 28")).toBeTruthy();
    expect(within(block).getAllByText("Продукти")).toHaveLength(6);
    expect(plain(block.textContent)).toContain("−11,50 €");
    expect(
      within(block)
        .getByRole("link", { name: /^Усі 28\s+транзакцій рахунку$/ })
        .getAttribute("href"),
    ).toBe(`#/money/transactions?account=${ACCOUNT_ID}`);
    const list = fake.urls.find((u) => u.pathname === "/v1/transactions")!;
    expect(list.searchParams.get("filter")).toBe(`accountId.eq:${ACCOUNT_ID}`);
    // At most one category read per shown row.
    expect(fake.urls.filter((u) => u.pathname.endsWith("/category"))).toHaveLength(6);
  });

  it("FIN-03@poc FR 13: a row of the card shows the name the list shows (pair account, merchant, counterparty, bank description) and the amount in the space's currency, «немає курсу» with no rate", async () => {
    const usd = (amount: string) => ({ amount, currency: "USD" });
    const base = (amount: { amount: string; currency: string } | null) => ({
      amount,
      converted: true,
      approximate: false,
      rate: amount ? { source: "NBU", date: "2026-11-09" } : null,
      unavailable: amount ? null : "no-rate",
    });
    const items = [
      tx(1, {
        counterparty: "SILPO KYIV",
        merchantName: "Сільпо",
        baseAmount: base(eur("-9.20")),
        amount: usd("-10.00"),
      }),
      tx(2, { counterparty: "SILPO", pairAccount: { id: OTHER_ID, name: "Накопичувальна" } }),
      tx(3, {
        counterparty: null,
        bankDescription: "Оплата Bolt",
        amount: usd("-5.00"),
        baseAmount: base(null),
      }),
    ];
    const fake = api({
      "/v1/transactions": {
        status: 200,
        body: { items, page: 1, pageSize: 25, count: 3, from: 1, to: 3, summary: null },
      },
    });
    renderAt(at, fake.client);
    const block = await screen.findByRole("region", { name: "Транзакції" });
    await within(block).findByText("Сільпо");
    expect(within(block).queryByText("SILPO KYIV")).toBeNull();
    expect(within(block).getByText("Накопичувальна")).toBeTruthy();
    expect(within(block).getByText("Оплата Bolt")).toBeTruthy();
    const text = plain(block.textContent);
    // The converted amount is the main one, the own-currency amount under it; no rate: the own amount and the mark.
    expect(text).toContain("−9,20 €");
    expect(text).toContain("−10,00 $");
    expect(text).toContain("немає курсу");
  });

  it("GRID-02@poc FR 6, FR 17, AC3: the account's transactions are a compact list of CMP-28 rows as on PocMoneyAccount — category icons, amounts on the right, no header, sort or selection of the full table", async () => {
    renderAt(at, api().client);
    const block = await screen.findByRole("region", { name: "Транзакції" });
    await within(block).findByText("Магазин 1");
    const rows = [...block.querySelectorAll<HTMLElement>(".ws-tx-row")];
    expect(rows).toHaveLength(6);
    // The list form of the row, never the table form of «Транзакції».
    for (const row of rows) {
      expect(row.classList.contains("ws-tx-row-list")).toBe(true);
      expect(row.classList.contains("ws-tx-row-table")).toBe(false);
      // The category with its icon on the coloured circle, and the amount last: the right edge of the row.
      expect(row.querySelector(".ws-tx-category-dot svg")).toBeTruthy();
      expect(row.lastElementChild!.className).toBe("ws-row-money");
    }
    expect(block.querySelector(".ws-tx-head, .ws-tx-table")).toBeNull();
    expect(within(block).queryByRole("columnheader")).toBeNull();
    expect(within(block).queryByRole("checkbox")).toBeNull();
    expect(within(block).queryByRole("button", { name: /Сортувати/ })).toBeNull();
    expect(screen.queryByRole("toolbar")).toBeNull();
    const dir2 = join(dir, "../../../../packages/ui/src/styles/components.css");
    const ui = readFileSync(dir2, "utf8").replace(/\s+/g, " ");
    expect(ui).toMatch(/\.ws-row-money \{[^}]*align-items: flex-end;/);
    // The list is one column no wider than the card: a long merchant is cut inside the row, never past the card.
    expect(css).toContain(".acard-rows { display: grid; grid-template-columns: minmax(0, 1fr); }");
    // FR 17: under the list, «Усі N транзакцій рахунку» opens «Транзакції» filtered by the account.
    const all = within(block).getByRole("link", { name: /^Усі 28\s+транзакцій рахунку$/ });
    expect(all.getAttribute("href")).toBe(`#/money/transactions?account=${ACCOUNT_ID}`);
    expect(
      all.closest(".acard-all")!.compareDocumentPosition(rows.at(-1)!) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });

  it("GRID-02@poc FR 18, AC11: «Цілі» lists the goals whose money is on this account — «Відпустка» with 300 € collected and 100 € a month; goals elsewhere are not shown", async () => {
    const goals = [
      goal({ name: "Відпустка" }),
      goal({
        id: "00000000-0000-4000-8000-0000000000d2",
        name: "Ноутбук",
        part: { kind: "account", accountId: ACCOUNT_ID, startAmount: eur("0.00"), freeBalance: null },
        collected: eur("5200.00"),
        target: eur("2000.00"),
        progressPercent: "100.0",
        requiredMonthly: null,
      }),
      goal({
        id: "00000000-0000-4000-8000-0000000000d3",
        name: "Інший рахунок",
        part: { kind: "envelope", accountId: OTHER_ID, startAmount: eur("0.00"), freeBalance: eur("1.00") },
      }),
      goal({
        id: "00000000-0000-4000-8000-0000000000d4",
        name: "Лише позначки",
        part: { kind: "marks", accountId: null, startAmount: eur("10.00"), freeBalance: null },
      }),
    ];
    renderAt(at, api({ "/v1/goals": { status: 200, body: { goals } } }).client);
    const block = await screen.findByRole("region", { name: "Цілі" });
    const items = await within(block).findAllByRole("listitem");
    expect(items).toHaveLength(2);
    const [vacation, laptop] = items.map((li) => plain(li.textContent));
    expect(vacation).toContain("Відпустка");
    expect(vacation).toContain("300,00 € з 1 200,00 €");
    expect(vacation).toContain("потрібно 100,00 € щомісяця");
    expect(vacation).toContain("25 %");
    // A goal with no required contribution (no date, or reached) shows what is collected only.
    expect(laptop).toContain("Ноутбук");
    expect(laptop).toContain("5 200,00 € з 2 000,00 €");
    expect(laptop).not.toContain("щомісяця");
    expect(within(block).queryByText("Інший рахунок")).toBeNull();
    expect(within(block).queryByText("Лише позначки")).toBeNull();
    expect(within(block).getByText("гроші лежать на цьому рахунку")).toBeTruthy();
  });

  it("GRID-02@poc FR 18, AC11: an account no goal keeps its money on has no block «Цілі»", async () => {
    const goals = [
      goal({
        name: "Інший рахунок",
        part: { kind: "envelope", accountId: OTHER_ID, startAmount: eur("0.00"), freeBalance: eur("1.00") },
      }),
    ];
    const fake = api({ "/v1/goals": { status: 200, body: { goals } } });
    renderAt(at, fake.client);
    await within(await screen.findByRole("region", { name: "Регулярні платежі" })).findByText(/Квартплата/);
    await waitFor(() => expect(fake.urls.some((u) => u.pathname === "/v1/goals")).toBe(true));
    await waitFor(() => expect(document.querySelector(".acard-goals")).toBeNull());
    expect(screen.queryByRole("region", { name: "Цілі" })).toBeNull();
  });

  it("GRID-02@poc FR 18 «Стани»: «Цілі» loads with a skeleton, a failed read is the block's error with «Спробувати ще раз»", async () => {
    let calls = 0;
    renderAt(
      at,
      api({
        "/v1/goals": () =>
          ++calls === 1
            ? problem(500, "INTERNAL")
            : { status: 200, body: { goals: [goal({ name: "Відпустка" })] } },
      }).client,
    );
    const block = await screen.findByRole("region", { name: "Цілі" });
    const alert = await within(block).findByRole("alert");
    expect(plain(alert.textContent)).toContain("Не вдалося показати картку. Решта сторінки працює.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(block.querySelector(".ws-skeleton")).toBeTruthy();
    expect(await within(block).findByText("Відпустка")).toBeTruthy();
  });

  it("GRID-02@poc FR 18 «Стани»: goals closed to the space (404) are no block «Цілі», the rest of the card stays", async () => {
    renderAt(at, api({ "/v1/goals": problem(404, "NOT_FOUND") }).client);
    await within(await screen.findByRole("region", { name: "Регулярні платежі" })).findByText(/Квартплата/);
    await waitFor(() => expect(document.querySelector(".acard-goals")).toBeNull());
  });

  it("S-053 «Транзакції»: an account without transactions says «Транзакцій ще немає» and asks for no categories", async () => {
    const fake = api({
      "/v1/transactions": {
        status: 200,
        body: { items: [], page: 1, pageSize: 25, count: 0, from: 0, to: 0, summary: null },
      },
    });
    renderAt(at, fake.client);
    const block = await screen.findByRole("region", { name: "Транзакції" });
    expect(await within(block).findByText("Транзакцій ще немає")).toBeTruthy();
    expect(within(block).queryByRole("link")).toBeNull();
    expect(fake.urls.some((u) => u.pathname === "/v1/categories")).toBe(false);
  });

  it("S-053 «Регулярні платежі»: this account's expenses with a next charge, soonest first, «2 списуються з цього рахунку», and «›» to «Регулярні платежі»", async () => {
    renderAt(at, api().client);
    const block = await screen.findByRole("region", { name: "Регулярні платежі" });
    await within(block).findByText(/Квартплата/);
    expect(within(block).getByText("2 списуються з цього рахунку")).toBeTruthy();
    const lines = within(block)
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(lines).toEqual(["Квартплата · 5 лист.−86,40 €", "Садочок · 10 лист.−120,00 €"]);
    expect(within(block).getByRole("link", { name: "Усі регулярні платежі" }).getAttribute("href")).toBe(
      "#/planning/recurring",
    );
  });

  it("S-053 «Регулярні платежі»: none on this account — «З цього рахунку регулярні платежі не списуються»", async () => {
    renderAt(at, api({ "/v1/recurring/payments": { status: 200, body: { items: [] } } }).client);
    const block = await screen.findByRole("region", { name: "Регулярні платежі" });
    expect(await within(block).findByText("З цього рахунку регулярні платежі не списуються")).toBeTruthy();
  });

  it("S-053 loading: the breadcrumbs and a skeleton in the shape of the four cards; no amounts yet", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((resolve) => (release = resolve));
    renderAt(at, api({ [`/v1/accounts/${ACCOUNT_ID}`]: () => pending }).client);
    expect(screen.getByRole("navigation", { name: "Хлібні крихти" })).toBeTruthy();
    expect(
      document.querySelectorAll(".acard-grid .ws-skeleton, .acard-grid [aria-busy='true']").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/€/)).toBeNull();
    release({ status: 200, body: detail() });
    expect(await screen.findByRole("heading", { level: 1, name: "Щоденний" })).toBeTruthy();
  });

  it("S-053 error: «✕ Помилка», what failed, «Код: …» and «Спробувати ще раз» reads the account again", async () => {
    let calls = 0;
    renderAt(
      at,
      api({
        [`/v1/accounts/${ACCOUNT_ID}`]: () =>
          ++calls === 1 ? problem(500, "INTERNAL") : { status: 200, body: detail() },
      }).client,
    );
    const alert = await screen.findByRole("alert");
    expect(plain(alert.textContent)).toContain("✕ Помилка");
    expect(plain(alert.textContent)).toContain("Не вдалося завантажити рахунок.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Щоденний" })).toBeTruthy();
  });

  it("S-053 a block that fails keeps the rest of the card: «Не вдалося показати картку. Решта сторінки працює.»", async () => {
    renderAt(at, api({ "/v1/recurring/payments": problem(503, "MODULE_UNAVAILABLE") }).client);
    const block = await screen.findByRole("region", { name: "Регулярні платежі" });
    expect(plain((await within(block).findByRole("alert")).textContent)).toContain(
      "Не вдалося показати картку. Решта сторінки працює.",
    );
    await within(card("Транзакції")).findByText("Магазин 1");
    expect(plain(card("Баланс").textContent)).toContain("5 200,00 €");
  });

  it("S-053 a category that cannot be read is the block's error, never a wrong «Без категорії»", async () => {
    renderAt(at, api({ category: problem(500, "INTERNAL") }).client);
    const block = await screen.findByRole("region", { name: "Транзакції" });
    expect(await within(block).findByRole("alert")).toBeTruthy();
    expect(within(block).queryByText("Без категорії")).toBeNull();
  });

  it("FIN-12@poc AC6 (screen): an account of another space or none at all is «Сторінку не знайдено» without its name, amounts or counts", async () => {
    const fake = api({ [`/v1/accounts/${ACCOUNT_ID}`]: problem(404, "NOT_FOUND") });
    renderAt(at, fake.client);
    expect(await screen.findByRole("heading", { level: 1, name: "Сторінку не знайдено" })).toBeTruthy();
    expect(screen.queryByText(/€/)).toBeNull();
    expect(fake.urls.some((u) => u.pathname === "/v1/transactions")).toBe(false);
  });

  it("FIN-12@poc FR 8 (screen): a closed account shows «Закритий» and offers no «Додати дані з файлів»", async () => {
    renderAt(
      at,
      api({
        [`/v1/accounts/${ACCOUNT_ID}`]: {
          status: 200,
          body: detail({ status: "closed", closedOn: "2026-09-30" }),
        },
      }).client,
    );
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(plain(h1.textContent)).toContain("Щоденний");
    expect(within(h1).getByText("Закритий")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    // UX-09 № 2: a closed account keeps «…» with the settings only (read only: no balance, merge or close).
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Налаштування рахунку"]);
  });

  it("S-053 route: `/money/accounts/<id>` is the card, `/money/accounts/new` and the settings path are not", () => {
    expect(accountIdOf(`/money/accounts/${ACCOUNT_ID}`)).toBe(ACCOUNT_ID);
    expect(accountIdOf("/money/accounts/new")).toBeNull();
    expect(accountIdOf(`/money/accounts/${ACCOUNT_ID}/settings`)).toBeNull();
    expect(accountPath(ACCOUNT_ID)).toBe(`/money/accounts/${ACCOUNT_ID}`);
    const route = resolveRoute(`/money/accounts/${ACCOUNT_ID}`);
    expect(route.kind === "child" && route.child.id).toBe("account");
  });
});

describe("GRID-02@poc FR 16 «Картка рахунку»: the balance chart", () => {
  // Names carry the no-break spaces of `keepNumbersTogether` («за 3 місяці»).
  const named = (text: string) => (name: string) => plain(name) === text;
  const HISTORY = `/v1/accounts/${ACCOUNT_ID}/balance-history`;
  const ranges = (urls: URL[]) =>
    urls.filter((u) => u.pathname === HISTORY).map((u) => u.searchParams.get("range"));

  it("GRID-02@poc AC9: the balance chart has the switch «1М · 3М · 1Р · Усе» with «3М» chosen and reads the 3 months", async () => {
    const { client, urls } = api();
    renderAt(at, client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    const group = within(balance).getByRole("radiogroup", { name: "Період графіка" });
    const options = within(group).getAllByRole("radio");
    expect(options.map((o) => o.closest("label")?.textContent)).toEqual(["1М", "3М", "1Р", "Усе"]);
    expect(within(group).getByRole("radio", { name: "3М" })).toHaveProperty("checked", true);
    await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") });
    expect(ranges(urls)).toEqual(["3m"]);
  });

  it("GRID-02@poc FR 16: beside the switch the view button is an inactive icon button «Вигляд: Графік», no view switch", async () => {
    renderAt(at, api().client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    const view = within(balance).getByRole("button", { name: "Вигляд: Графік" });
    expect(view.getAttribute("aria-disabled")).toBe("true");
    expect(view.textContent).toBe("");
    expect(view.className).toContain("ws-icon-button");
    expect(view.getAttribute("aria-pressed")).toBeNull();
    // The view button and the period switch share one row of tools beside the heading.
    expect(view.closest(".acard-chart-tools")).toBe(
      within(balance).getByRole("radiogroup", { name: "Період графіка" }).closest(".acard-chart-tools"),
    );
    expect(
      within(balance)
        .queryAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["1М", "3М", "1Р", "Усе"]);
  });

  it("GRID-02@poc FR 16 data: the line of the period's balances under its change «▲ 1 260,00 € · 32,0 % за 3 місяці»", async () => {
    renderAt(at, api().client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    const chart = await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") });
    expect(chart.querySelector("[data-series='EUR'] path")).not.toBeNull();
    // One line the card already names and totals: no legend.
    expect(balance.querySelector(".ws-chart-legend")).toBeNull();
    const change = balance.querySelector(".acard-change")!;
    expect(plain(change.textContent)).toContain("▲ 1 260,00 € · 32,0 %");
    expect(plain(change.textContent)).toContain("за 3 місяці");
    // DS-04: the direction is also said in words, not by the arrow and colour alone.
    expect(plain(change.textContent)).toMatch(/зросл/);
    // The order of the canvas: the balance, its change, then the line.
    // The sign is its own span (DS-08@ds: 0.55 em), so the total is read as a whole.
    const total = balance.querySelector(".accounts-total")!;
    expect(plain(total.textContent)).toBe("5 200,00 €");
    expect(total.compareDocumentPosition(change) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(change.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("GRID-02@poc FR 16: choosing «1Р» reads the year and the change label names it «за рік»; «Усе» — «за весь час», «1М» — «за місяць»", async () => {
    const { client, urls } = api();
    renderAt(at, client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") });
    for (const [option, range, label] of [
      ["1Р", "1y", "за рік"],
      ["Усе", "all", "за весь час"],
      ["1М", "1m", "за місяць"],
    ] as const) {
      fireEvent.click(within(balance).getByRole("radio", { name: option }));
      await within(balance).findByRole("group", { name: named(`Баланс, EUR, ${label}`) });
      expect(within(balance).getByRole("radio", { name: option })).toHaveProperty("checked", true);
      expect(plain(balance.querySelector(".acard-change")!.textContent)).toContain(label);
      expect(ranges(urls).at(-1)).toBe(range);
    }
  });

  it("GRID-02@poc FR 16 «Стани» loading: the chart is a skeleton of its height while the balance and the rest of the card are shown", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((resolve) => (release = resolve));
    renderAt(at, api({ [`/v1/accounts/${ACCOUNT_ID}/balance-history`]: () => pending }).client);
    const balance = await screen.findByRole("region", { name: "Баланс" });
    expect(plain(balance.textContent)).toContain("5 200,00 €");
    expect(balance.querySelector(".ws-skeleton")).not.toBeNull();
    expect(within(balance).getByRole("radiogroup", { name: "Період графіка" })).toBeTruthy();
    release({ status: 200, body: history() });
    await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") });
    expect(balance.querySelector(".ws-skeleton")).toBeNull();
  });

  it("GRID-02@poc FR 16 «Стани» error: «Не вдалося побудувати графік», «Код: …» and «Спробувати ще раз» reads it again; the rest of the card stays", async () => {
    let calls = 0;
    renderAt(
      at,
      api({
        [`/v1/accounts/${ACCOUNT_ID}/balance-history`]: () =>
          ++calls === 1 ? problem(500, "INTERNAL") : { status: 200, body: history() },
      }).client,
    );
    const balance = await screen.findByRole("region", { name: "Баланс" });
    const alert = await within(balance).findByRole("alert");
    expect(plain(alert.textContent)).toContain("Не вдалося побудувати графік");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    expect(plain(balance.textContent)).toContain("5 200,00 €");
    await within(card("Транзакції")).findByText("Магазин 1");
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(
      await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") }),
    ).toBeTruthy();
    expect(calls).toBe(2);
  });

  it("GRID-02@poc FR 16 «Стани» empty: an account without history says «Ще немає історії» and shows no change", async () => {
    renderAt(
      at,
      api({
        [`/v1/accounts/${ACCOUNT_ID}/balance-history`]: {
          status: 200,
          body: history("3m", { currencies: [{ currency: "EUR", change: eur("0.00"), points: [] }] }),
        },
      }).client,
    );
    const balance = await screen.findByRole("region", { name: "Баланс" });
    expect(await within(balance).findByText("Ще немає історії")).toBeTruthy();
    expect(balance.querySelector(".acard-change")).toBeNull();
    expect(within(balance).getByRole("radiogroup", { name: "Період графіка" })).toBeTruthy();
  });

  it("GRID-02@poc FR 16: a multi-currency account has a line and a change per currency, without conversion", async () => {
    const multi = detail({
      currencies: [
        { currency: "EUR", balance: eur("5200.00"), balanceDate: "2026-11-02", balanceSet: true },
        {
          currency: "UAH",
          balance: { amount: "4300.00", currency: "UAH" },
          balanceDate: "2026-11-02",
          balanceSet: true,
        },
      ],
    });
    const uah = (amount: string) => ({ amount, currency: "UAH" });
    const two = history("3m", {
      currencies: [
        ...history().currencies,
        {
          currency: "UAH",
          change: uah("-700.00"),
          points: [
            { date: "2026-08-02", balance: uah("5000.00") },
            { date: "2026-11-02", balance: uah("4300.00") },
          ],
        },
      ],
    });
    renderAt(
      at,
      api({
        [`/v1/accounts/${ACCOUNT_ID}`]: { status: 200, body: multi },
        [`/v1/accounts/${ACCOUNT_ID}/balance-history`]: { status: 200, body: two },
      }).client,
    );
    const balance = await screen.findByRole("region", { name: "Баланс" });
    await within(balance).findByRole("group", { name: named("Баланс, EUR, за 3 місяці") });
    expect(within(balance).getByRole("group", { name: named("Баланс, UAH, за 3 місяці") })).toBeTruthy();
    const changes = [...balance.querySelectorAll(".acard-change")].map((c) => plain(c.textContent));
    expect(changes[0]).toContain("▲ 1 260,00 €");
    expect(changes[1]).toContain("▼ 700,00 ₴ · 14,0 %");
  });

  it("GRID-02@poc FR 16 (П-15): the chart's texts in English — «1M · 3M · 1Y · All», «View: Chart», the label and «for 3 months»", async () => {
    const { client } = api();
    render(
      <AuthApiProvider value={client}>
        <I18nProvider initialLocale="en">
          <HideAmountsProvider>
            <BalanceChartTools range="3m" onRange={() => undefined} />
            <BalanceChart accountId={ACCOUNT_ID} range="3m" />
          </HideAmountsProvider>
        </I18nProvider>
      </AuthApiProvider>,
    );
    expect(screen.getByRole("button", { name: "View: Chart" })).toBeTruthy();
    const group = screen.getByRole("radiogroup", { name: "Chart period" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["1M", "3M", "1Y", "All"]);
    expect(await screen.findByRole("group", { name: named("Balance, EUR, for 3 months") })).toBeTruthy();
    expect(plain(document.querySelector(".acard-change")!.textContent)).toContain("for 3 months");
  });
});
