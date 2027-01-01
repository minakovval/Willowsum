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
import { findLoadError } from "../testing/findError.ts";

/**
 * FIN-03@poc d): S-047 «Деталь транзакції» with the menu «…» and «Історія змін» (canvas PocMoneyTxDetail,
 * PocMoneyTxDetailNoReceipt; «Тексти» PocMoneyTxDetailTexts). Synthetic data only.
 */
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "transactionDetail.css"),
  "utf8",
).replace(/\s+/g, " ");
const ACC = "00000000-0000-4000-8000-000000000001";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const TX = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const DETAIL = `#/money/transactions/${TX}`;
const HISTORY = `${DETAIL}/history`;

/**
 * «Історія змін» is a page of its own (CMP-21@poc «Призначення»: much content is a separate page; a modal never
 * scrolls): no dialog, its own heading, breadcrumbs up to the transaction and a link back to it.
 */
async function historyPage() {
  await pick("Історія змін");
  await waitFor(() => expect(window.location.hash).toBe(HISTORY));
  await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Історія змін"));
  expect(screen.queryByRole("dialog")).toBeNull();
  const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
  expect(within(crumbs).getByRole("link", { name: "Сільпо" }).getAttribute("href")).toBe(DETAIL);
  return screen.getByRole("heading", { level: 1 }).closest<HTMLElement>("section")!;
}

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

const side = (transactionId: string) => ({
  transactionId,
  accountId: ACC,
  amount: { amount: "-42.80", currency: "EUR" },
  date: "2026-11-02",
});
const PAIR = { first: side(TX), second: side(OTHER) };

type Handlers = Record<string, Reply | (() => Reply | Promise<Reply>)>;
function handlers(over: Handlers = {}, row = tx()): Handlers {
  return {
    [`GET /v1/transactions/${TX}`]: { status: 200, body: row },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "merchant" },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    ...over,
  };
}

function open(h: Handlers = handlers(), hash = DETAIL) {
  const api = fakeApi(h);
  renderAt(hash, api.client);
  return api;
}

const card = () => screen.getByRole("heading", { level: 1 }).closest<HTMLElement>("section")!;
const loaded = () =>
  waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Сільпо" })).toBeTruthy());
const more = () => within(card()).getByRole("button", { name: "Ще дії" });
async function menuItems() {
  if (!screen.queryByRole("menu")) await act(async () => more().click());
  const menu = screen.getByRole("menu", { name: "Ще дії" });
  return within(menu).getAllByRole("menuitem");
}
const labels = (items: HTMLElement[]) => items.map((i) => i.querySelector(".ws-menu-label")?.textContent);
async function pick(name: string) {
  const item = (await menuItems()).find((i) => i.textContent?.includes(name))!;
  await act(async () => item.click());
}

beforeEach(() => {
  // The year is written only for a date of another year, so the tests run on a fixed day of 2026.
  vi.setSystemTime(new Date("2026-12-04T10:00:00Z"));
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("FIN-03@poc d): S-047 «Деталь транзакції»", () => {
  it("FIN-03@poc FR 13, FIN-03@main-flows AC14: a row of S-046 opens the details of its transaction", async () => {
    const row = tx();
    open(
      handlers({
        "GET /v1/transactions": {
          status: 200,
          body: {
            items: [row],
            page: 1,
            pageSize: 25,
            count: 1,
            from: 1,
            to: 1,
            summary: Object.fromEntries(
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
            ),
          },
        },
        "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
        "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
      }),
      "#/money/transactions",
    );
    const link = await screen.findByRole("link", { name: /^Сільпо,/ });
    act(() => {
      window.location.hash = link.getAttribute("href")!;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await loaded();
    // The title is set by an effect after the render that shows the heading: wait for it, do not read it at once.
    await waitFor(() => expect(document.title).toContain("Сільпо"));
    expect(screen.queryByRole("region", { name: "Питання про правило" })).toBeNull();
  });

  it("FIN-03@poc FR 13: an inflow with an expense category reads «Повернення» in the row «Тип» and in «Змінити тип», not «Дохід»", async () => {
    open(handlers({}, tx({ type: "income", amount: { amount: "25.00", currency: "EUR" } })));
    await loaded();
    const term = within(card()).getByText("Тип", { selector: "dt" });
    expect(term.parentElement!.querySelector("dd")!.textContent).toContain("Повернення");
    fireEvent.click(within(card()).getByRole("button", { name: "Змінити тип" }));
    const dialog = await screen.findByRole("dialog", { name: "Змінити тип" });
    expect(within(dialog).getByRole("radio", { name: "Повернення" })).toBeTruthy();
    expect(within(dialog).queryByRole("radio", { name: "Дохід" })).toBeNull();
  });

  it("GRID-02@poc FR 3: the address of a transaction (a deep link, a new tab) opens S-047 as a page of its own; «Закрити» goes back to the list (a click in the list opens the panel: DS-01@poc AC20)", async () => {
    const row = tx();
    open(
      handlers({
        "GET /v1/transactions": {
          status: 200,
          body: {
            items: [row],
            page: 1,
            pageSize: 25,
            count: 1,
            from: 1,
            to: 1,
            summary: Object.fromEntries(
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
            ),
          },
        },
        "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
        "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
      }),
      "#/money/transactions",
    );
    const link = await screen.findByRole("link", { name: /^Сільпо,/ });
    expect(link.getAttribute("href")).toBe(DETAIL);
    act(() => {
      window.location.hash = DETAIL;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await loaded();
    // The detail replaced the list: no table, no tabs, no toolbar of the list next to it.
    expect(document.querySelector(".tx-list, .tx-table")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    const close = within(card()).getByRole("link", { name: "Закрити" });
    expect(close.getAttribute("href")).toBe("#/money/transactions");
    act(() => {
      window.location.hash = close.getAttribute("href")!;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByRole("link", { name: /^Сільпо,/ })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Транзакції" })).toBeTruthy();
  });

  it("FIN-03@poc FR 27: the heading — initials, the counterparty, «дата, час · рахунок · Проведена» and the amount; «Категорія» with its source, «Опис»; breadcrumbs and «Закрити» back to the list", async () => {
    open();
    await loaded();
    const c = card();
    expect(c.querySelector(".ws-tx-logo")?.textContent).toBe("С");
    const line = plain(c.querySelector(".txd-head > p.ws-muted")?.textContent);
    expect(line).toMatch(/^2 лист\. 2026.*, \d\d:\d\d · Поточний ··4417 · Проведена$/);
    expect(plain(c.querySelector(".txd-amount")?.textContent)).toContain("−42,80 €");
    const facts = c.querySelector(".txd-facts")!;
    // «Теги» and «Нотатка» follow (BUD-13@poc FR 1, row 117; canvas PocMoneyTxDetail).
    expect([...facts.querySelectorAll("dt")].map((d) => d.textContent)).toEqual([
      "Категорія",
      "Тип",
      "Теги",
      "Нотатка",
      "Опис",
    ]);
    expect(facts.textContent).toContain("Продукти");
    expect(facts.textContent).toContain("як раніше");
    expect(facts.textContent).toContain("Продукти на тиждень");
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Транзакції" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
    expect(within(c).getByRole("link", { name: "Закрити" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
  });

  it("DS-24@ui-base FR 1 (Е-5 rule 2, batch item 2026-12-07-08): the facts and «З виписки» are one «назва — значення» grid — dt then dd in every row, the pencil column as wide with or without a pencil", async () => {
    open(handlers({}, tx({ bankDescription: "SILPO 0042 KYIV", valueDate: "2026-11-03" })));
    await loaded();
    const lists = [...card().querySelectorAll(".txd-facts")];
    expect(lists.length).toBe(2);
    for (const row of lists.flatMap((l) => [...l.children])) {
      const tags = [...row.children].map((c) => c.tagName);
      expect(tags.slice(0, 2)).toEqual(["DT", "DD"]);
      expect(tags.slice(2).every((t) => t === "DD")).toBe(true);
      expect(plain(row.children[1]?.textContent)).not.toBe(plain(row.children[0]?.textContent));
    }
    // Rows with a pencil («Категорія», «Опис») and without one («Теги», «Нотатка», «З виписки») share the columns.
    expect(css).toContain(
      ".txd-facts > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 3fr) var(--ws-space-6);",
    );
  });

  it("FIN-03@poc FR 27: the menu «…» of a manual transaction that is no «Можливий дубль» — «Позначити як переказ» (IMP-03 FR 24), «Історія змін» and «Видалити» (last, a danger item); nothing to hide (FIN-03 FR 18)", async () => {
    open();
    await loaded();
    const items = await menuItems();
    // owner 2026-12-10: no «Позначити як переказ» here — the pencil in «Тип» is the entry
    expect(labels(items)).toEqual(["Розділити", "Схожі транзакції", "Історія змін", "Видалити"]);
    expect(items.at(-1)!.dataset.tone).toBe("danger");
    expect(screen.getByRole("menu").querySelector("[role='separator']")).toBeTruthy();
  });

  it("FIN-03@poc FR 18: a «Можливий дубль» of two manual transactions — «Приховати транзакцію» (POST …/hide); hidden, it shows «Приховано» and «Показати транзакцію» (FR 16)", async () => {
    let row = tx();
    const api = open(
      handlers({
        [`GET /v1/transactions/${TX}`]: () => ({ status: 200, body: row }),
        "GET /v1/duplicate-proposals": { status: 200, body: { items: [PAIR], count: 1, more: false } },
        [`POST /v1/transactions/${TX}/hide`]: () => {
          row = tx({ hidden: true });
          return { status: 200, body: row };
        },
        [`POST /v1/transactions/${TX}/show`]: () => {
          row = tx();
          return { status: 200, body: row };
        },
      }),
    );
    await loaded();
    expect(card().querySelector(".txd-marks")?.textContent).toContain("Можливий дубль");
    expect(labels(await menuItems())).toEqual(
      expect.arrayContaining(["Приховати транзакцію", "Історія змін", "Видалити"]),
    );
    await act(async () => screen.getByRole("menuitem", { name: /Приховати транзакцію/ }).click());
    await waitFor(() => expect(card().querySelector(".txd-marks")?.textContent).toContain("Приховано"));
    expect(api.calls.some((c) => c.method === "POST" && c.path.endsWith("/hide"))).toBe(true);
    await pick("Показати транзакцію");
    await waitFor(() => expect(card().querySelector(".txd-marks")?.textContent).not.toContain("Приховано"));
    expect(api.calls.some((c) => c.method === "POST" && c.path.endsWith("/show"))).toBe(true);
  });

  it("FIN-03@poc FR 18: a side of a transfer is never hidden, even in a «Можливий дубль» pair", async () => {
    open(
      handlers(
        { "GET /v1/duplicate-proposals": { status: 200, body: { items: [PAIR], count: 1, more: false } } },
        tx({
          transfer: {
            id: OTHER,
            counterpartId: OTHER,
            side: "outflow",
            date: "2026-11-02",
            fee: null,
            rate: null,
          },
        }),
      ),
    );
    await loaded();
    expect(card().querySelector(".txd-marks")?.textContent).toContain("переказ");
    expect(labels(await menuItems())).toEqual(["Схожі транзакції", "Історія змін", "Видалити"]);
  });

  it.each([
    ["a name, an amount and a date", {}, "Видалити «Сільпо», −42,80 € від 2 листопада?"],
    [
      "money in carries «+»",
      { amount: { amount: "2400.00", currency: "EUR" }, type: "income" },
      "Видалити «Сільпо», +2 400,00 € від 2 листопада?",
    ],
    ["without a name, the amount and the date", { counterparty: null }, "Видалити −42,80 € від 2 листопада?"],
    ["another year", { date: "2025-12-12" }, "Видалити «Сільпо», −42,80 € від 12 грудня 2025?"],
  ])("FIN-03@poc FR 27: the delete question names the transaction: %s", async (_case, over, question) => {
    vi.setSystemTime(new Date("2026-12-04T10:00:00Z"));
    try {
      open(handlers({}, tx(over)));
      await waitFor(() => expect(card().querySelector("h1")).toBeTruthy());
      await waitFor(() => expect(more()).toBeTruthy());
      await pick("Видалити");
      expect(plain(screen.getByRole("alertdialog").querySelector("h2")!.textContent!)).toBe(question);
    } finally {
      vi.useRealTimers();
    }
  });

  it("FIN-03@poc AC10: «Видалити» asks to confirm; «Видалити транзакцію» sends DELETE and goes back to the list", async () => {
    const api = open(
      handlers({ [`DELETE /v1/transactions/${TX}`]: { status: 200, body: { deleted: true } } }),
    );
    await loaded();
    await pick("Видалити");
    const confirm = screen.getByRole("alertdialog", {
      name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/,
    });
    expect(confirm.textContent).toContain("залишок рахунку повернеться до попереднього значення");
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
    // The safe way out has the focus, never the dangerous action (CMP-21@poc AC1).
    expect(document.activeElement?.textContent).toBe("Скасувати");
    await act(async () => within(confirm).getByRole("button", { name: "Видалити транзакцію" }).click());
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
    expect(api.calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      `/v1/transactions/${TX}`,
    ]);
  });

  it("FIN-03@poc FR 16: a failed delete stays in the dialog with «Код: …»; nothing else changes", async () => {
    open(handlers({ [`DELETE /v1/transactions/${TX}`]: problem(409, "TRANSACTION_IN_TRANSFER") }));
    await loaded();
    await pick("Видалити");
    const confirm = screen.getByRole("alertdialog", {
      name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/,
    });
    await act(async () => within(confirm).getByRole("button", { name: "Видалити транзакцію" }).click());
    await waitFor(() => expect(confirm.textContent).toContain("Не вдалося видалити транзакцію"));
    // CMP-21@poc «Стани»: a failed action inside the dialog says «Помилка».
    expect(plain(confirm.textContent)).toContain(
      "Помилка. Не вдалося видалити транзакцію. Спробуйте ще раз.",
    );
    expect(confirm.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(window.location.hash).toBe(DETAIL);
  });

  it("FIN-03@poc FR 11: a merged record shows «Об’єднано» and «Роз’єднати», which sends DELETE …/merge", async () => {
    let row = tx({ mergedDuplicates: [OTHER] });
    const api = open(
      handlers({
        [`GET /v1/transactions/${TX}`]: () => ({ status: 200, body: row }),
        [`DELETE /v1/transactions/${TX}/merge`]: () => {
          row = tx();
          return { status: 200, body: { transaction: row, restored: [] } };
        },
      }),
    );
    await loaded();
    expect(card().querySelector(".txd-marks")?.textContent).toContain("Об’єднано");
    // The server refuses to delete a record with merged duplicates (TRANSACTION_MERGED): «Видалити» is not offered.
    expect(labels(await menuItems())).toEqual(expect.arrayContaining(["Роз’єднати", "Історія змін"]));
    await act(async () => screen.getByRole("menuitem", { name: "Роз’єднати" }).click());
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Роз’єднати" })).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE" && c.path.endsWith("/merge"))).toBe(true);
  });

  it("FIN-03@poc FR 20: «Історія змін» — the audit entries oldest first: when, who, what; amounts, dates and names shown, free text only «змінено» (П-10)", async () => {
    const history = {
      items: [
        {
          id: "00000000-0000-4000-8000-000000000101",
          occurredAt: "2026-11-02T09:14:00Z",
          actor: "you",
          channel: "web",
          action: "create",
          changes: [
            { field: "accountId", before: null, after: ACC, masked: false },
            { field: "amount", before: null, after: "-42.80", masked: false },
            { field: "counterparty", before: null, after: "•••", masked: true },
          ],
        },
        {
          id: "00000000-0000-4000-8000-000000000102",
          occurredAt: "2026-11-03T10:00:00Z",
          actor: "you",
          channel: "web",
          action: "update",
          changes: [
            { field: "amount", before: "-40.00", after: "-42.80", masked: false },
            { field: "description", before: "•••", after: "•••", masked: true },
            { field: "transfer.side", before: null, after: "outflow", masked: false },
            { field: "transfer.with", before: null, after: OTHER, masked: false },
          ],
        },
        {
          id: "00000000-0000-4000-8000-000000000103",
          occurredAt: "2026-11-03T11:00:00Z",
          actor: "system",
          channel: "system",
          action: "update",
          changes: [
            { field: "categoryId", before: null, after: FOOD, masked: false },
            { field: "source", before: "none", after: "rule", masked: false },
          ],
        },
      ],
      truncated: false,
    };
    open(handlers({ [`GET /v1/transactions/${TX}/history`]: { status: 200, body: history } }));
    await loaded();
    const dialog = await historyPage();
    await waitFor(() => expect(dialog.querySelectorAll(".txd-history > li").length).toBe(3));
    const entries = [...dialog.querySelectorAll(".txd-history > li")].map((li) => ({
      head: plain(li.querySelector(".txd-history-head")?.textContent),
      lines: [...li.querySelectorAll("ul > li")].map((l) => plain(l.textContent)),
    }));
    expect(entries[0]!.head).toMatch(/^2 лист\. 2026.* · Ви · Створено$/);
    expect(entries[0]!.lines).toEqual(["Рахунок: Поточний ··4417", "Сума: −42,80 €"]);
    expect(entries[1]!.head).toMatch(/ · Ви · Змінено$/);
    expect(entries[1]!.lines).toEqual([
      "Сума: було −40,00 € → стало −42,80 €",
      "Опис: змінено",
      "Переказ: змінено",
    ]);
    // CMP-79@ds: the old value is <del>, the new one <ins>; a masked or unreadable line has neither.
    const changed = dialog.querySelectorAll(".txd-history > li")[1]!.querySelectorAll("ul > li");
    expect(plain(changed[0]!.querySelector("del")!.textContent)).toBe("було −40,00 €");
    expect(plain(changed[0]!.querySelector("ins")!.textContent)).toBe("стало −42,80 €");
    expect(changed[1]!.querySelector("del, ins")).toBeNull();
    expect(changed[2]!.querySelector("del, ins")).toBeNull();
    expect(entries[2]!.head).toMatch(/ · Система · Змінено$/);
    expect(entries[2]!.lines).toEqual([
      "Категорія: було — → стало Продукти",
      "Джерело категорії: було Без категорії → стало за правилом",
    ]);
    expect(dialog.textContent).not.toContain("•••");
    expect(dialog.textContent).not.toContain(OTHER);
  });

  it("CMP-79@ds FR 1: a masked change in «Історія змін» shows no value, in hidden text either; equal lines read once", async () => {
    const change = (field: string, before: string, after: string, masked: boolean) => ({
      field,
      before,
      after,
      masked,
    });
    const history = {
      items: [
        {
          id: "00000000-0000-4000-8000-000000000201",
          occurredAt: "2026-11-03T10:00:00Z",
          actor: "you",
          channel: "web",
          action: "update",
          changes: [
            change("amount", "-11.11", "-22.22", true),
            change("date", "2026-11-01", "2026-11-02", false),
            change("date", "2026-11-01", "2026-11-02", false),
          ],
        },
      ],
      truncated: false,
    };
    open(handlers({ [`GET /v1/transactions/${TX}/history`]: { status: 200, body: history } }));
    await loaded();
    const dialog = await historyPage();
    await waitFor(() => expect(dialog.querySelector(".txd-history ul")).not.toBeNull());
    const lines = dialog.querySelectorAll(".txd-history ul > li");
    expect(lines).toHaveLength(2);
    expect(plain(lines[0]!.textContent)).toBe("Сума: змінено");
    expect(lines[0]!.querySelector("del, ins, [title], [aria-label]")).toBeNull();
    expect(dialog.innerHTML).not.toMatch(/11[,.]11|22[,.]22/);
  });

  it("BUD-01@poc AC13 (the details): «Продукти» is its icon on a coloured circle, «Без категорії» a dashed chip with no icon", async () => {
    open();
    await loaded();
    await waitFor(() => expect(card().querySelector(".ws-tx-category-dot")).not.toBeNull());
    const chip = card().querySelector(".ws-tx-category")!;
    expect(chip.textContent).toBe("Продукти");
    expect(chip.querySelector(".ws-tx-category-dot")!.getAttribute("data-tone")).toBeTruthy();
    expect(chip.querySelector(".ws-tx-category-dot svg")).not.toBeNull();
  });

  it("BUD-01@poc AC13 (the details): a transaction without a category shows the dashed «Без категорії» chip with no icon", async () => {
    open(
      handlers({
        [`GET /v1/transactions/${TX}/category`]: {
          status: 200,
          body: { transactionId: TX, categoryId: null, source: "none" },
        },
      }),
    );
    await loaded();
    await waitFor(() => expect(card().querySelector(".ws-tx-category-none")).not.toBeNull());
    const chip = card().querySelector(".ws-tx-category-none")!;
    expect(chip.textContent).toBe("Без категорії");
    expect(chip.querySelector("svg")).toBeNull();
  });

  it("FIN-03@poc FR 27: «Історія змін» — over the server's cap «Показано лише останні N змін»; none yet — «Змін ще немає»", async () => {
    const entry = (n: number) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      occurredAt: "2026-11-03T10:00:00Z",
      actor: "you",
      channel: "web",
      action: "update",
      changes: [{ field: "date", before: "2026-11-01", after: "2026-11-02", masked: false }],
    });
    let answer: unknown = { items: [entry(1), entry(2)], truncated: true };
    open(handlers({ [`GET /v1/transactions/${TX}/history`]: () => ({ status: 200, body: answer }) }));
    await loaded();
    let dialog = await historyPage();
    await waitFor(() => expect(plain(dialog.textContent)).toContain("Показано лише останні зміни: 2."));
    expect(plain(dialog.querySelector(".txd-history ul")?.textContent)).toMatch(
      /^Дата: було 1 лист\. 2026.* → стало 2 лист\. 2026/,
    );
    answer = { items: [], truncated: false };
    await act(async () =>
      within(screen.getByRole("navigation", { name: "Хлібні крихти" }))
        .getByRole("link", { name: "Сільпо" })
        .click(),
    );
    await waitFor(() => expect(window.location.hash).toBe(DETAIL));
    await loaded();
    dialog = await historyPage();
    await waitFor(() => expect(dialog.textContent).toContain("Змін ще немає"));
  });

  it("FIN-03@poc FR 27: «Історія змін» that failed — «Не вдалося завантажити історію змін.», «Код: …» and «Спробувати ще раз»", async () => {
    let fail = true;
    open(
      handlers({
        [`GET /v1/transactions/${TX}/history`]: () =>
          fail ? problem(503, "INTERNAL") : { status: 200, body: { items: [], truncated: false } },
      }),
    );
    await loaded();
    const dialog = await historyPage();
    const alert = await findLoadError(dialog);
    expect(alert.textContent).toContain("Не вдалося завантажити історію змін.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    await act(async () => within(alert).getByRole("button", { name: "Спробувати ще раз" }).click());
    await waitFor(() => expect(dialog.textContent).toContain("Змін ще немає"));
  });

  it("FIN-03@poc AC12: a transaction of another space (404) is «Сторінку не знайдено», nothing of it shown", async () => {
    open(handlers({ [`GET /v1/transactions/${TX}`]: problem(404, "NOT_FOUND") }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Сторінку не знайдено"),
    );
    expect(document.body.textContent).not.toContain("Сільпо");
  });

  it("S-047 states: loading — a skeleton under «Транзакція»; error — «✕ Помилка», what failed, «Код: …» and «Спробувати ще раз»; no menu (no disabled or empty state applies)", async () => {
    let release: ((r: Reply) => void) | null = null;
    let fail = true;
    open(
      handlers({
        [`GET /v1/transactions/${TX}`]: () =>
          fail
            ? new Promise<Reply>((resolve) => {
                release = resolve;
              })
            : { status: 200, body: tx() },
      }),
    );
    await waitFor(() => expect(release).not.toBeNull());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Транзакція");
    expect(document.querySelector(".txd .ws-skeleton, .txd [aria-busy='true']")).toBeTruthy();
    await act(async () => release!(problem(500, "INTERNAL")));
    const alert = await findLoadError();
    expect(alert.textContent).toContain("✕ Помилка");
    expect(alert.textContent).toContain("Не вдалося завантажити транзакцію.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    fail = false;
    await act(async () => within(alert).getByRole("button", { name: "Спробувати ще раз" }).click());
    await loaded();
  });

  it("S-047: a failed «Приховати транзакцію» shows «Не вдалося приховати транзакцію» with «Код: …» in the details", async () => {
    open(
      handlers({
        "GET /v1/duplicate-proposals": { status: 200, body: { items: [PAIR], count: 1, more: false } },
        [`POST /v1/transactions/${TX}/hide`]: problem(409, "TRANSACTION_NOT_HIDEABLE"),
      }),
    );
    await loaded();
    await pick("Приховати транзакцію");
    const alert = await within(card()).findByRole("alert");
    expect(alert.textContent).toContain("✕ Помилка");
    expect(alert.textContent).toContain("Не вдалося приховати транзакцію. Спробуйте ще раз.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    // The hide error is the page's own; the delete confirmation opens clean.
    await pick("Видалити");
    const confirm = screen.getByRole("alertdialog", {
      name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/,
    });
    expect(confirm.textContent).not.toContain("Не вдалося приховати транзакцію");
  });
});

describe("FIN-03@poc FR 17, FR 39: «Об'єднати» of a «Можливий дубль» in the details (owner, 2026-11-28)", () => {
  const withPair = (other: Record<string, unknown>, over: Handlers = {}, row = tx()) =>
    handlers(
      {
        "GET /v1/duplicate-proposals": { status: 200, body: { items: [PAIR], count: 1, more: false } },
        [`GET /v1/transactions/${OTHER}`]: { status: 200, body: tx({ id: OTHER, ...other }) },
        ...over,
      },
      row,
    );
  const mergeButton = async () => {
    if (!screen.queryByRole("menu")) await act(async () => more().click());
    return within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Об’єднати" });
  };

  it("FIN-03@poc AC26: a manual one and the bank's posted one — «Об’єднати» sends POST …/merge with the other as the duplicate and opens the record that stays; no «Приховати транзакцію»", async () => {
    const api = open(
      withPair(
        { source: "imported" },
        {
          [`POST /v1/transactions/${TX}/merge`]: {
            status: 200,
            body: tx({ id: OTHER, source: "imported", mergedDuplicates: [TX] }),
          },
        },
      ),
    );
    await loaded();
    expect(labels(await menuItems())).not.toContain("Приховати транзакцію");
    await act(async () => more().click());
    await act(async () => (await mergeButton())!.click());
    await waitFor(() => expect(window.location.hash).toBe(`#/money/transactions/${OTHER}`));
    const merge = api.calls.find((c) => c.method === "POST" && c.path.endsWith("/merge"));
    expect(merge).toMatchObject({ path: `/v1/transactions/${TX}/merge`, body: { duplicateId: OTHER } });
  });

  it("FIN-03@poc AC34: the bank's one «Очікує» — «Очікує проведення» instead of «Об’єднати»; nothing is sent", async () => {
    const api = open(withPair({ source: "imported", status: "pending" }));
    await loaded();
    await waitFor(() => expect(within(card()).getByText("Очікує проведення")).toBeTruthy());
    expect(await mergeButton()).toBeNull();
    expect(labels(await menuItems())).not.toContain("Приховати транзакцію");
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("FIN-03@poc AC34: opened on the bank's «Очікує» one itself — the same hint, no «Об’єднати»", async () => {
    open(withPair({ source: "manual" }, {}, tx({ source: "imported", status: "pending" })));
    await loaded();
    await waitFor(() => expect(within(card()).getByText("Очікує проведення")).toBeTruthy());
    expect(await mergeButton()).toBeNull();
  });

  it("FIN-03@poc FR 39: once the bank has posted it the hint is gone and «Об’єднати» is there", async () => {
    open(withPair({ source: "imported", status: "posted" }));
    await loaded();
    await waitFor(async () => expect(await mergeButton()).not.toBeNull());
    expect(within(card()).queryByText("Очікує проведення")).toBeNull();
  });

  it("FIN-03@poc FR 11: two manual ones — «Об’єднати» keeps this one (reloaded in place); «Приховати транзакцію» stays in the menu (FR 18)", async () => {
    let row = tx();
    const api = open(
      withPair(
        { source: "manual" },
        {
          [`GET /v1/transactions/${TX}`]: () => ({ status: 200, body: row }),
          [`POST /v1/transactions/${TX}/merge`]: () => {
            row = tx({ mergedDuplicates: [OTHER] });
            return { status: 200, body: row };
          },
        },
      ),
    );
    await loaded();
    expect(labels(await menuItems())).toContain("Приховати транзакцію");
    await act(async () => more().click());
    await act(async () => (await mergeButton())!.click());
    await waitFor(() => expect(card().querySelector(".txd-marks")?.textContent).toContain("Об’єднано"));
    expect(window.location.hash).toBe(DETAIL);
    expect(api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/merge"))).toHaveLength(1);
  });

  it("FIN-03@poc FR 39: a merge the server refuses (409 TRANSACTION_PENDING) shows «Не вдалося об’єднати транзакції» with «Код: …»", async () => {
    open(
      withPair(
        { source: "imported" },
        { [`POST /v1/transactions/${TX}/merge`]: problem(409, "TRANSACTION_PENDING") },
      ),
    );
    await loaded();
    await act(async () => (await mergeButton())!.click());
    const alert = await within(card()).findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося об’єднати транзакції. Спробуйте ще раз.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
  });
});

describe("FIN-03@poc, guide 10.5: a failed action says what was not done, and whose fault an unknown answer is", () => {
  it("a 500 on «Приховати транзакцію» names the action and says the cause is on our side", async () => {
    open(
      handlers({
        "GET /v1/duplicate-proposals": { status: 200, body: { items: [PAIR], count: 1, more: false } },
        [`POST /v1/transactions/${TX}/hide`]: problem(500, "INTERNAL"),
      }),
    );
    await loaded();
    await pick("Приховати транзакцію");
    const alert = await within(card()).findByRole("alert");
    expect(alert.textContent).toContain(
      "Не вдалося приховати транзакцію. Причина на нашому боці. Спробуйте ще раз.",
    );
  });
});

describe("UX-09@poc: the way back from «Історія змін»", () => {
  it("UX-09@poc: only the breadcrumbs lead back, no second link", async () => {
    open(
      handlers({
        [`GET /v1/transactions/${TX}/history`]: { status: 200, body: { items: [], truncated: false } },
      }),
    );
    await loaded();
    await historyPage();
    expect(screen.getByRole("navigation", { name: "Хлібні крихти" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Назад до транзакції" })).toBeNull();
  });
});
