import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { dateTrigger, pickDate } from "../testing/pickDate.ts";
import { endSession } from "../auth/session.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { filteredTransactionsPath } from "./filters.ts";
import { findLoadError } from "../testing/findError.ts";

/**
 * FIN-03@poc AC21, FR 34; DAT-01@poc FR 7; CMP-32@poc — the filters of S-046 «Транзакції» (canvas
 * PocMoneyTxFilters, PocMoneyTxNoResults; «Тексти» PocMoneyTxTexts). The fake API filters by the `filter` values of
 * the query as the server's whitelist does (joined by AND). Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const ACC2 = "00000000-0000-4000-8000-000000000002";
const CAT = "00000000-0000-4000-8000-000000000099";
const ACC3 = "00000000-0000-4000-8000-000000000003";
const TAG = "00000000-0000-4000-8000-0000000000a1";
const TAG2 = "00000000-0000-4000-8000-0000000000b2";
const txId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });

/** 30 transactions: odd ones on «Поточний», even on «Кредитна»; every third one an income; n.50 € each. */
function tx(n: number) {
  const income = n % 3 === 0;
  return {
    id: txId(n),
    accountId: n % 2 ? ACC : ACC2,
    amount: eur(income ? `${n}.50` : `-${n}.50`),
    type: income ? "income" : "expense",
    date: `2026-11-${String(n).padStart(2, "0")}`,
    counterparty: n % 5 === 0 ? `Сільпо ${n}` : `Мерчант ${n}`,
    description: null,
    status: n === 4 ? "pending" : "posted",
    source: "manual",
    hidden: false,
    split: n === 7 ? { mode: "categories", needsReview: false, parts: [] } : null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: n === 8 ? [{ id: TAG, name: "родина" }] : [],
    review: null,
    version: 1,
    recordedAt: "2026-11-02T09:14:00Z",
  };
}
const ALL = Array.from({ length: 30 }, (_, i) => tx(i + 1));
type Tx = ReturnType<typeof tx>;

const total = (amount: string) => ({
  total: eur(amount),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
});
const SUMMARY = {
  currency: "EUR",
  income: total("1.00"),
  expense: total("-1.00"),
  difference: total("0.00"),
};

/** One `filter` value as the server's whitelist reads it. */
function matches(t: Tx, filter: string): boolean {
  const [, field, op, value] = /^(\w+)\.(\w+):(.*)$/.exec(filter)!;
  const magnitude = Math.abs(Number(t.amount.amount));
  switch (`${field}.${op}`) {
    case "search.has":
      return t.counterparty.includes(value!);
    case "accountId.eq":
      return t.accountId === value;
    case "accountId.in":
      return value!.split(",").includes(t.accountId);
    case "type.eq":
      return (value === "in") === Number(t.amount.amount) > 0;
    case "amount.gte":
      return magnitude >= Number(value);
    case "amount.lte":
      return magnitude <= Number(value);
    case "date.gte":
      return t.date >= value!;
    case "date.lte":
      return t.date <= value!;
    case "status.eq":
      return t.status === value;
    case "split.eq":
      return (t.split !== null) === (value === "true");
    case "tag.in":
      return t.tags.some((tag) => value!.split(",").includes(tag.id));
    case "tag.eq":
      return t.tags.some((tag) => tag.id === value);
    case "category.eq":
      // The category of a transaction is not part of this fixture: a category filter shows the first six.
      return ALL.indexOf(t) < 6;
    case "counterparty.has":
      return t.counterparty.includes(value!);
    default:
      throw new Error(`unexpected filter ${filter}`);
  }
}

function listReply(_call: Call, url: URL): Reply {
  const q = url.searchParams;
  const filters = q.getAll("filter");
  const shown = ALL.filter((t) => filters.every((f) => matches(t, f)));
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
      summary: SUMMARY,
    },
  };
}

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

function open(hash = "#/money/transactions", list: (call: Call, url: URL) => Reply = listReply) {
  const queries: URLSearchParams[] = [];
  const handlers: Record<string, Reply | ((call: Call, url: URL) => Reply)> = {
    "GET /v1/transactions": (call, url) => {
      queries.push(url.searchParams);
      return list(call, url);
    },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [
          account(ACC, "Поточний", "4417"),
          account(ACC2, "Кредитна", "9021"),
          account(ACC3, "Ощадний", "1180"),
        ],
        nextCursor: null,
      },
    },
    "GET /v1/transaction-tags": {
      status: 200,
      body: {
        items: [
          { id: TAG, name: "родина", count: 1 },
          { id: TAG2, name: "відпустка", count: 0 },
        ],
      },
    },
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          {
            id: "00000000-0000-4000-8000-000000000098",
            kind: "expense",
            name: "Харчування",
            categories: [
              { id: CAT, name: "Кава", kind: "expense", icon: "coffee", color: colors["chart-cat-2"].light },
            ],
          },
        ],
      },
    },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
  };
  for (const t of ALL)
    handlers[`GET /v1/transactions/${t.id}/category`] = {
      status: 200,
      body: { transactionId: t.id, categoryId: null, source: "manual" },
    };
  const api = fakeApi(handlers);
  renderAt(hash, api.client);
  return { api, lists: () => queries, lastFilters: () => queries.at(-1)?.getAll("filter") ?? [] };
}

const loaded = () =>
  waitFor(() => expect(document.querySelectorAll(".tx-table tbody tr").length).toBeGreaterThan(0));
const rows = () => [...document.querySelectorAll<HTMLElement>(".tx-table tbody tr")];
const toolbar = () => screen.getByRole("toolbar", { name: "Керування списком" });
const filtersButton = () => within(toolbar()).getByRole("button", { name: /^Фільтри/ });
const panel = () => screen.getByRole("dialog", { name: "Фільтри" });
const rowButton = (label: string) => within(panel()).getByRole("button", { name: new RegExp(`^${label}:`) });
const range = () => plain(document.querySelector(".ws-pagination__range")?.textContent);
const chips = () => [...document.querySelectorAll(".ws-filter-chip")].map((c) => plain(c.textContent));
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

function check(label: string, ...options: string[]) {
  fireEvent.click(rowButton(label));
  const list = screen.getByRole("listbox", { name: label });
  for (const o of options) fireEvent.click(within(list).getByRole("option", { name: o }));
  // A list of several values stays open; close it as a press elsewhere would.
  if (screen.queryByRole("listbox", { name: label })) fireEvent.keyDown(list, { key: "Escape" });
}

function typeIn(label: string, values: Record<string, string>) {
  fireEvent.click(rowButton(label));
  for (const [name, value] of Object.entries(values))
    fireEvent.change(screen.getByLabelText(name, { selector: "input" }), { target: { value } });
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
}

const apply = () => fireEvent.click(within(panel()).getByRole("button", { name: "Застосувати" }));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("S-046 «Транзакції»: the filters built so far — not yet «Категорії», «Стан: можливий дубль» or several states, so the requirement items they belong to are not claimed", () => {
  it("FIN-03@poc AC21: «Рахунки: Поточний» and «Тип: списання», then «Застосувати» — the panel closes, the list shows only such transactions and the pagination row shows their number", async () => {
    const { lastFilters } = open();
    await loaded();
    expect(range()).toBe("1–25 з 30");
    fireEvent.click(filtersButton());
    check("Рахунки", "Поточний ··4417");
    check("Тип", "Списання");
    // Nothing is applied until «Застосувати».
    expect(lastFilters()).toEqual([]);
    apply();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(lastFilters()).toEqual([`accountId.eq:${ACC}`, "type.eq:out"]));
    // Odd and not divisible by 3 among 1–30: 10 transactions.
    await waitFor(() => expect(range()).toBe("1–10 з 10"));
    expect(rows()).toHaveLength(10);
    expect(rows().every((r) => r.textContent?.includes("Поточний ··4417"))).toBe(true);
    expect(rows().every((r) => plain(r.querySelector(".ws-row-money")?.textContent).startsWith("−"))).toBe(
      true,
    );
    expect(plain(within(toolbar()).getByRole("status").textContent)).toBe("Знайдено 10 транзакцій");
  });

  it("GRID-02@poc FR 8: the filters are one button «Фільтри · N» in the toolbar with the panel aligned to that button and a quiet row of chips of the active filters beside it", async () => {
    open();
    await loaded();
    expect(within(toolbar()).getAllByRole("button", { name: /^Фільтри/ })).toHaveLength(1);
    fireEvent.click(filtersButton());
    check("Рахунки", "Поточний ··4417");
    check("Тип", "Списання");
    apply();
    await waitFor(() => expect(filtersButton().textContent).toBe("Фільтри · 2"));
    const bar = filtersButton().closest(".ws-filter-bar")!;
    // The button is first in its anchor; the chips are a list in the row of their own under the toolbar (CMP-32@poc AC4, П-5).
    const anchor = filtersButton().parentElement!;
    expect(anchor.classList.contains("ws-filter-anchor")).toBe(true);
    expect(anchor.firstElementChild).toBe(filtersButton());
    expect(bar.querySelector(".ws-filter-chips")).toBeNull();
    const row = toolbar().parentElement!.querySelector<HTMLElement>(".ws-list-panel__chips")!;
    expect(toolbar().contains(row)).toBe(false);
    const list = within(row).getByRole("list", { name: /./ });
    expect(list.classList.contains("ws-filter-chips")).toBe(true);
    expect(row.querySelector(".ws-filter-chiprow")!.lastElementChild!.textContent).toBe("Скинути все");
    expect(toolbar().compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...list.querySelectorAll(".ws-filter-chip")].map((c) => plain(c.textContent))).toEqual([
      "Рахунок: Поточний ··4417",
      "Тип: списання",
    ]);
    // The panel belongs to the bar and starts at the button's edge, right under it.
    fireEvent.click(filtersButton());
    expect(panel().parentElement).toBe(anchor);
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/ui/src/styles/components.css"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(css).toContain(".ws-filter-anchor { position: relative;");
    expect(css).toMatch(
      /\.ws-filter-panel \{ position: absolute; inset-inline-start: 0; inset-block-start: calc\(100% \+ var\(--ws-space-2\)\);/,
    );
  });

  it("filter panel: one button «Фільтри» opens the panel under it with rows «підпис — випадний список» Період, Рахунки, Категорії, Тип, Сума, Стан, Теги, Мерчант; unset ones say «Будь-який» or «Усі» in grey; no «Умова» (FLW-19@poc FR 1)", async () => {
    open();
    await loaded();
    const button = filtersButton();
    expect(button.textContent).toBe("Фільтри");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(button);
    expect([...panel().querySelectorAll(".ws-filter-row__label")].map((l) => l.textContent)).toEqual([
      "Період",
      "Рахунки",
      "Категорії",
      "Тип",
      "Сума",
      "Стан",
      "Теги",
      "Отримувач / платник",
    ]);
    const shown = [...panel().querySelectorAll<HTMLButtonElement>(".ws-filter-row__button")];
    expect(shown.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Період: Будь-який",
      "Рахунки: Усі",
      "Категорії: Усі",
      "Тип: Списання і надходження",
      "Сума: Будь-яка",
      "Стан: Будь-який",
      "Теги: Будь-які",
      "Отримувач / платник: Будь-який",
    ]);
    expect(shown.every((b) => b.hasAttribute("data-unset"))).toBe(true);
    expect(within(panel()).queryByText(/Умова/)).toBeNull();
    expect(
      within(panel())
        .getAllByRole("button")
        .slice(-2)
        .map((b) => b.textContent),
    ).toEqual(["Скинути все", "Застосувати"]);
  });

  it("CMP-32@poc AC4: with «Рахунки: Поточний, Ощадний» and «Тип: списання» the button says «Фільтри · 2», the chips stand beside it with «×», the open panel shows «Поточний ··4417, Ощадний ··1180» and the unset rows in grey; «×» removes one filter", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    check("Рахунки", "Поточний ··4417", "Ощадний ··1180");
    check("Тип", "Списання");
    apply();
    await waitFor(() => expect(lastFilters()).toEqual([`accountId.in:${ACC},${ACC3}`, "type.eq:out"]));
    expect(filtersButton().textContent).toBe("Фільтри · 2");
    expect(chips()).toEqual(["Рахунки: 2", "Тип: списання"]);
    expect(
      screen.getByRole("button", { name: "Прибрати фільтр: Рахунки — Поточний ··4417, Ощадний ··1180" }),
    ).toBeTruthy();
    fireEvent.click(filtersButton());
    expect(rowButton("Рахунки").getAttribute("aria-label")).toBe("Рахунки: Поточний ··4417, Ощадний ··1180");
    expect(rowButton("Рахунки").hasAttribute("data-unset")).toBe(false);
    expect(rowButton("Сума").hasAttribute("data-unset")).toBe(true);
    fireEvent.keyDown(panel(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Тип — списання" }));
    await waitFor(() => expect(lastFilters()).toEqual([`accountId.in:${ACC},${ACC3}`]));
    expect(filtersButton().textContent).toBe("Фільтри · 1");
    expect(chips()).toEqual(["Рахунки: 2"]);
  });

  it("filter panel: «Період» and «Сума» take «від» and «до» inside the drop-down, «Стан» one state, «Теги» several with check boxes, «Мерчант» a text it contains — each goes to the server's filter", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    fireEvent.click(rowButton("Період"));
    pickDate("від", "2026-11-05");
    pickDate("до", "2026-11-20");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    typeIn("Сума", { від: "5,5", до: "18" });
    check("Стан", "Розділені");
    check("Теги", "родина", "відпустка");
    typeIn("Отримувач / платник", { містить: " Мерчант " });
    apply();
    await waitFor(() =>
      expect(lastFilters()).toEqual([
        "date.gte:2026-11-05",
        "date.lte:2026-11-20",
        "amount.gte:5.5",
        "amount.lte:18",
        "split.eq:true",
        `tag.in:${TAG},${TAG2}`,
        "counterparty.has:Мерчант",
      ]),
    );
    expect(filtersButton().textContent).toBe("Фільтри · 5");
    expect(chips()).toEqual([
      "5 лист. 2026 р. – 20 лист. 2026 р.",
      "Сума: 5,5 – 18",
      "Стан: розділені",
      "Теги: 2",
      "Отримувач / платник: Мерчант",
    ]);
    expect(
      screen
        .getAllByRole("button", { name: /^Прибрати фільтр/ })
        .map((b) => plain(b.getAttribute("aria-label"))),
    ).toContain("Прибрати фільтр: Період — 5 лист. 2026 р. – 20 лист. 2026 р.");
    // «Розділені» (n 7) and «родина» (n 8) never meet: the server joins the filters by AND.
    expect(await screen.findByRole("heading", { name: "Нічого не знайдено" })).toBeTruthy();
  });

  it("CMP-02@ds FR 15: a merchant over 200 characters is not sent — the panel stays open", async () => {
    const { lastFilters, lists } = open();
    await loaded();
    const before = lists().length;
    fireEvent.click(filtersButton());
    typeIn("Отримувач / платник", { містить: "x".repeat(201) });
    apply();
    expect(panel()).toBeTruthy();
    await act(async () => new Promise((done) => setTimeout(done, 50)));
    expect(lists().length).toBe(before);
    expect(lastFilters()).toEqual([]);
  });

  it("FIN-03@poc AC35: the ready periods set «від» and «до», and the chip says the choice in words with its dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-19T12:00:00Z"));
    try {
      const { lastFilters } = open();
      await loaded();
      const cases = [
        ["Цей місяць", "2026-11-01", "2026-11-30", "Цей місяць: 1–30 лист. 2026"],
        ["Минулий місяць", "2026-10-01", "2026-10-31", "Минулий місяць: 1–31 жовт. 2026"],
        ["Цей рік", "2026-01-01", "2026-12-31", "Цей рік: 1 січ. – 31 груд. 2026"],
      ] as const;
      for (const [name, from, to, chip] of cases) {
        fireEvent.click(filtersButton());
        fireEvent.click(rowButton("Період"));
        const choice = await screen.findByRole("button", { name });
        fireEvent.click(choice);
        expect(choice.getAttribute("aria-pressed")).toBe("true");
        // The row is narrow: it says the choice only, «від» and «до» below it say the dates.
        expect(rowButton("Період").textContent).not.toContain("2026");
        fireEvent.keyDown(document.activeElement!, { key: "Escape" });
        apply();
        await waitFor(() => expect(lastFilters()).toEqual([`date.gte:${from}`, `date.lte:${to}`]));
        expect(chips()).toEqual([chip]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("CMP-02@ds AC42: «Застосувати» waits while «Від» holds a refused date; a ready period replaces it", async () => {
    const { lists } = open();
    await loaded();
    const before = lists().length;
    fireEvent.click(filtersButton());
    fireEvent.click(rowButton("Період"));
    const from = await screen.findByRole<HTMLInputElement>("textbox", { name: /^від/i });
    fireEvent.change(from, { target: { value: "31022026" } });
    fireEvent.keyDown(from, { key: "Enter" });
    apply();
    expect(panel()).toBeTruthy();
    expect(from.value).toBe("31.02.2026");
    expect(lists().length).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Цей місяць" }));
    expect(from.value).not.toBe("31.02.2026");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("filter panel: an amount the server cannot take is not sent — «Застосувати» keeps the panel open and the field says why", async () => {
    const { lastFilters, lists } = open();
    await loaded();
    const before = lists().length;
    fireEvent.click(filtersButton());
    typeIn("Сума", { від: "10 €" });
    apply();
    expect(panel()).toBeTruthy();
    fireEvent.click(rowButton("Сума"));
    expect(plain(panel().querySelector(".ws-field-error")?.textContent)).toBe(
      "Помилка. Введіть суму числом, наприклад 1 200,50.",
    );
    expect(lists().length).toBe(before);
    expect(lastFilters()).toEqual([]);
  });

  it("CMP-02@ds AC31: «Сума від» takes only the amount from a pasted text, whatever its currency, says so and filters by it (FR 17)", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    fireEvent.click(rowButton("Сума"));
    const from = within(panel()).getByRole<HTMLInputElement>("textbox", { name: "від" });
    fireEvent.paste(from, { clipboardData: { getData: () => "Разом 1 250,00 грн з ПДВ 20%" } });
    expect(from.value).toBe("1250,00");
    expect(plain(panel().textContent)).toContain("Взято зі вставленого: 1 250,00");
    apply();
    await waitFor(() => expect(lastFilters()).toEqual(["amount.gte:1250.00"]));
  });

  it.each(["1 250,00 грн", "1 250,00 €", "€1 250,00"])(
    "CMP-02@ds AC31: «Сума від» takes a pasted «%s» as the amount field does (FR 17)",
    async (text) => {
      const { lastFilters } = open();
      await loaded();
      fireEvent.click(filtersButton());
      fireEvent.click(rowButton("Сума"));
      const from = within(panel()).getByRole<HTMLInputElement>("textbox", { name: "від" });
      fireEvent.paste(from, { clipboardData: { getData: () => text } });
      expect(from.value).toBe("1250,00");
      apply();
      await waitFor(() => expect(lastFilters()).toEqual(["amount.gte:1250.00"]));
    },
  );

  it("CMP-02@ds AC32: a text without one amount stays in «Сума від» with the error (FR 17)", async () => {
    open();
    await loaded();
    fireEvent.click(filtersButton());
    fireEvent.click(rowButton("Сума"));
    const from = within(panel()).getByRole<HTMLInputElement>("textbox", { name: "від" });
    fireEvent.paste(from, { clipboardData: { getData: () => "12,50 € та 3,00 €" } });
    expect(from.value).toBe("12,50 € та 3,00 €");
    expect(from.getAttribute("aria-invalid")).toBe("true");
    expect(plain(panel().textContent)).toContain("Введіть суму числом");
  });

  it("filter panel: «Скинути все» removes every filter at once; the panel closes", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    check("Рахунки", "Кредитна ··9021");
    check("Стан", "Очікує");
    apply();
    await waitFor(() => expect(lastFilters()).toEqual([`accountId.eq:${ACC2}`, "status.eq:pending"]));
    fireEvent.click(filtersButton());
    fireEvent.click(within(panel()).getByRole("button", { name: "Скинути все" }));
    await waitFor(() => expect(lastFilters()).toEqual([]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(chips()).toEqual([]);
    expect(filtersButton().textContent).toBe("Фільтри");
  });

  it("FIN-03@poc «Стани інтерфейсу», DAT-01@poc «Стани інтерфейсу», GRID-02@poc EC2, CMP-23@poc AC2: filters that match nothing show «Нічого не знайдено», not the empty state of a space without transactions; the chips stay, and DS-03@poc AC6: no action button", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    typeIn("Отримувач / платник", { містить: "ikea" });
    apply();
    const title = await screen.findByRole("heading", { name: "Нічого не знайдено" });
    const state = title.closest("section")!;
    expect(plain(state.textContent)).toContain(
      "Немає транзакцій за цими фільтрами. Спробуйте змінити або скинути фільтри.",
    );
    expect(screen.queryByText("Транзакцій ще немає")).toBeNull();
    expect(within(state).queryAllByRole("button")).toEqual([]);
    expect(chips()).toEqual(["Отримувач / платник: ikea"]);
    expect(lastFilters()).toEqual([expect.anything()]);
  });

  it("DS-03@poc AC6: with a search and filters the text names both, and «Скинути пошук» keeps the filters", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    typeIn("Отримувач / платник", { містить: "ikea" });
    apply();
    await screen.findByRole("heading", { name: "Нічого не знайдено" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Пошук транзакцій" }), {
      target: { value: "obi" },
    });
    const text = "За запитом «obi» транзакцій немає. Перевірте написання і фільтри або скиньте пошук.";
    const state = (await screen.findByText(text)).closest("section")!;
    fireEvent.click(within(state).getByRole("button", { name: "Скинути пошук" }));
    await waitFor(() => expect(lastFilters()).toHaveLength(1));
    expect(chips()).toEqual(["Отримувач / платник: ikea"]);
    expect((screen.getByRole("searchbox", { name: "Пошук транзакцій" }) as HTMLInputElement).value).toBe("");
  });
});

describe("FIN-03@poc FR 34, DAT-01@poc FR 7: filters from a link and back", () => {
  it("BUD-12@main-flows AC1: «Без категорії: 164» of «Готово» opens this page with the filter «без категорії» (`category.eq:none`) as a chip; the link's query is dropped from the address", async () => {
    expect(filteredTransactionsPath({ uncategorized: true })).toBe("/money/transactions?uncategorized=1");
    const { lastFilters } = open(`#${filteredTransactionsPath({ uncategorized: true })}`);
    await waitFor(() => expect(lastFilters()).toEqual(["category.eq:none"]));
    await waitFor(() => expect(chips()).toEqual(["Стан: без категорії"]));
    expect(filtersButton().textContent).toBe("Фільтри · 1");
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
  });

  it("FIN-03@poc FR 34, GRID-02@poc AC10: «Усі N транзакцій рахунку» opens this page with the active filter «Рахунок: <назва>» as a chip with «×»; the link's query is dropped from the address", async () => {
    expect(filteredTransactionsPath({ account: ACC })).toBe(`/money/transactions?account=${ACC}`);
    const { lists, lastFilters } = open(`#${filteredTransactionsPath({ account: ACC })}`);
    await waitFor(() => expect(lastFilters()).toEqual([`accountId.eq:${ACC}`]));
    await waitFor(() => expect(chips()).toEqual(["Рахунок: Поточний ··4417"]));
    expect(filtersButton().textContent).toBe("Фільтри · 1");
    expect(window.location.hash).toBe("#/money/transactions");
    await waitFor(() => expect(range()).toBe("1–15 з 15"));
    // The list never showed every transaction first with the filter's chip on it.
    expect(lists().at(-1)!.getAll("filter")).toEqual([`accountId.eq:${ACC}`]);
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Рахунки — Поточний ··4417" }));
    await waitFor(() => expect(lastFilters()).toEqual([]));
  });

  it("FIN-03@poc FR 34: «Схожі транзакції» opens this page with «Отримувач / платник: <назва>»", async () => {
    const { lastFilters } = open(`#${filteredTransactionsPath({ merchant: "Сільпо" })}`);
    await waitFor(() => expect(lastFilters()).toEqual(["counterparty.has:Сільпо"]));
    await waitFor(() => expect(chips()).toEqual(["Отримувач / платник: Сільпо"]));
    await waitFor(() => expect(range()).toBe("1–6 з 6"));
  });

  it("BUD-01@poc AC20, FIN-03@poc FR 22: «Показати транзакції» of the delete dialog opens this page with «Категорія: Кава»; the list asks for `category.eq`, the chip's «×» takes it away", async () => {
    expect(filteredTransactionsPath({ category: CAT })).toBe(`/money/transactions?category=${CAT}`);
    const { lastFilters } = open(`#${filteredTransactionsPath({ category: CAT })}`);
    await waitFor(() => expect(lastFilters()).toEqual([`category.eq:${CAT}`]));
    await waitFor(() => expect(chips()).toEqual(["Категорія: Кава"]), { timeout: 1500 });
    expect(filtersButton().textContent).toBe("Фільтри · 1");
    expect(window.location.hash).toBe("#/money/transactions");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Категорії — Кава" }));
    await waitFor(() => expect(lastFilters()).toEqual([]));
  });

  it("FIN-03@poc FR 22: a category with more than 20 000 transactions (422 LIMIT_REACHED) says so instead of the connection error, with no retry button", async () => {
    open(`#${filteredTransactionsPath({ category: CAT })}`, (call, url) =>
      url.searchParams.getAll("filter").some((f) => f.startsWith("category.eq:"))
        ? problem(422, "LIMIT_REACHED")
        : listReply(call, url),
    );
    const alert = await findLoadError();
    expect(plain(alert.textContent)).toContain("Категорія має понад 20 000 транзакцій");
    expect(plain(alert.textContent)).not.toContain("Перевірте з’єднання");
    expect(within(alert).queryByRole("button")).toBeNull();
  });

  it("FIN-03@poc FR 22: «Категорії» of the panel chooses categories by name", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    await waitFor(() => rowButton("Категорії"));
    check("Категорії", "Кава");
    apply();
    await waitFor(() => expect(lastFilters()).toEqual([`category.eq:${CAT}`]));
    expect(chips()).toEqual(["Категорія: Кава"]);
  });

  it("DAT-01@poc AC1, FR 7: the user opens a record from a filtered list and comes back — the filters come back with their chips", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    check("Рахунки", "Кредитна ··9021");
    apply();
    await waitFor(() => expect(range()).toBe("1–15 з 15"));
    const row = screen.getAllByRole("link", { name: /^Мерчант 2,/ })[0]!;
    go(row.getAttribute("href")!);
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    go("#/money/transactions");
    await waitFor(() => expect(range()).toBe("1–15 з 15"));
    expect(lastFilters()).toEqual([`accountId.eq:${ACC2}`]);
    expect(chips()).toEqual(["Рахунок: Кредитна ··9021"]);
  });

  it("ACC-04@poc FR 2, DAT-01@poc FR 7: the filters applied before the session ended are not kept for the next sign-in in the same tab", async () => {
    const first = open();
    await loaded();
    fireEvent.click(filtersButton());
    check("Рахунки", "Кредитна ··9021");
    apply();
    await waitFor(() => expect(first.lastFilters()).toEqual([`accountId.eq:${ACC2}`]));
    expect(sessionStorage.getItem("ws:list-state:transactions")).toContain(ACC2);
    act(() => endSession("idle"));
    cleanup();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(ACC2);
    const second = open();
    await loaded();
    expect(second.lists().every((q) => q.getAll("filter").length === 0)).toBe(true);
    expect(chips()).toEqual([]);
  });

  it("DAT-01@poc FR 7: a stored view with filters of the wrong shape is not used — the list opens without filters", async () => {
    for (const filters of [
      { accounts: ["not-an-id"] },
      { amountFrom: "-5" },
      { dateFrom: "2026-02-30" },
      { dateFrom: "0019-01-05" },
      { state: "duplicate" },
      { merchant: "x".repeat(201) },
    ]) {
      const state = {
        page: 1,
        pageSize: 25,
        sort: { column: "when", direction: "desc" },
        search: "",
        filters: {
          dateFrom: "",
          dateTo: "",
          accounts: [],
          type: null,
          amountFrom: "",
          amountTo: "",
          state: null,
          categories: [],
          tags: [],
          merchant: "",
          ...filters,
        },
      };
      sessionStorage.setItem("ws:list-state:transactions", JSON.stringify({ state, scrollY: 0 }));
      const opened = open();
      await loaded();
      expect(opened.lists()[0]!.getAll("filter")).toEqual([]);
      cleanup();
    }
  });

  it("№ 36: typing the short year «19» into «від» does not crash the field and sends no filter", async () => {
    const { lastFilters } = open();
    await loaded();
    fireEvent.click(filtersButton());
    fireEvent.click(rowButton("Період"));
    const from = dateTrigger("від") as HTMLInputElement;
    for (const text of ["0", "01", "01.0", "01.01.", "01.01.1", "01.01.19", "01.01.0019"])
      fireEvent.change(from, { target: { value: text } });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    apply();
    await loaded();
    expect(lastFilters()).toEqual([]);
    expect(screen.getByRole("button", { name: /^Фільтри/ })).toBeTruthy();
  });
});
