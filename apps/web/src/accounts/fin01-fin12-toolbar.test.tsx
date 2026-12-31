import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { plain, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { compareDecimal } from "./filters.ts";
import type { Account, AccountsSummary } from "./api.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * FIN-01@poc FR 23 (header and list toolbar of S-050 «Рахунки») and FIN-12@poc AC18 (filters «Тип», «Валюта»,
 * «Джерело» and the sort by «Баланс») — canvas PocMoneyAccounts. Synthetic accounts only.
 */
afterEach(cleanup);
const eur = (amount: string) => ({ amount, currency: "EUR" });
const uah = (amount: string) => ({ amount, currency: "UAH" });
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function account(over: Partial<Account> & Pick<Account, "name">): Account {
  const balance = over.currencies?.[0]?.amount ?? eur("0.00");
  return {
    id: id(),
    kind: "current",
    group: "cash",
    institution: null,
    number: null,
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: "2026-11-01",
    favourite: false,
    hidden: false,
    includeInNetWorth: true,
    state: over.status === "closed" ? "closed" : "active",
    inProfileCurrency: { total: balance, approximate: false, unavailableCount: 0 },
    currencies: [
      {
        currency: balance.currency,
        amount: balance,
        equivalent: balance,
        rateDate: null,
        approximate: false,
        restricted: false,
      },
    ],
    creditCard: null,
    loan: null,
    ...over,
  };
}

type Handler = Reply | ((query: string) => Reply | Promise<Reply>);

/** A fake API on the app's origin for the two reads of the page; `queries` records each list request's query. */
function api(items: Account[], sum: AccountsSummary = summaryOf(), over: Record<string, Handler> = {}) {
  const queries: string[] = [];
  const handlers: Record<string, Handler> = {
    "/v1/accounts": (query) => ({
      status: 200,
      body: {
        items: query.includes("includeClosed=true") ? items : items.filter((a) => a.status === "active"),
        nextCursor: null,
      },
    }),
    "/v1/accounts/summary": { status: 200, body: sum },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const handler = request.method === "GET" ? handlers[url.pathname] : undefined;
    if (url.pathname === "/v1/accounts") queries.push(url.search);
    const reply = typeof handler === "function" ? await handler(url.search) : handler;
    if (reply === undefined || reply === "network") return new Response(null, { status: 599 });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)), queries };
}

const group = (name: string) => screen.getByRole("region", { name });

function summaryOf(): AccountsSummary {
  return {
    currency: "EUR",
    cash: { total: eur("0.00"), approximate: false, unavailableCount: 0 },
    moneyTogether: {
      total: eur("0.00"),
      approximate: false,
      unavailableCount: 0,
      staleRateCount: 0,
      rate: { source: "NBU", date: "2026-11-02" },
      breakdown: [],
    },
    credit: {
      cardDebt: { total: eur("0.00"), approximate: false, unavailableCount: 0 },
      loanDebt: { total: null, approximate: false, unavailableCount: 0 },
    },
    sources: { import: 1, manual: 3 },
    netWorth: { total: eur("0.00"), approximate: false, unavailableCount: 0 },
    hidden: { cash: 0, credit: 0 },
  } as AccountsSummary;
}

function inUah(name: string, equivalent: string, source: Account["source"]) {
  return account({
    name,
    source,
    kind: source === "import" ? "savings" : "current",
    inProfileCurrency: { total: eur(equivalent), approximate: false, unavailableCount: 0 },
    currencies: [
      {
        currency: "UAH",
        amount: uah("1000.00"),
        equivalent: eur(equivalent),
        rateDate: "2026-11-02",
        approximate: false,
        restricted: false,
      },
    ],
  });
}
const euro = account({
  name: "Євро",
  currencies: [
    {
      currency: "EUR",
      amount: eur("500.00"),
      equivalent: eur("500.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  inProfileCurrency: { total: eur("500.00"), approximate: false, unavailableCount: 0 },
});
const big = inUah("Велика гривня", "900.00", "import");
const small = inUah("Мала гривня", "100.00", "manual");
const open = () => renderAt("#/money/accounts", api([euro, big, small]).client);
const toolbar = () => screen.getByRole("toolbar", { name: "Керування списком" });
const filtersButton = () => within(toolbar()).getByRole("button", { name: /^Фільтри/ });
const panel = () => screen.getByRole("dialog", { name: "Фільтри" });
const names = () =>
  [...document.querySelectorAll(".accounts-name .accounts-name-text")].map((n) => plain(n.textContent));

describe("FIN-01@poc FR 23: header and list toolbar of «Рахунки»", () => {
  it("FIN-01@poc FR 23: the header has «Імпортувати виписку» and the tonal «Додати рахунок» and no «…»; the toolbar above the table has the search and «Фільтри» (with «Показати закриті» in its panel), no button «Параметри», and no «Колонки», «Змінити порядок» or unnamed «+ Додати»", async () => {
    open();
    await screen.findByText("Євро");
    const head = document.querySelector(".accounts-head")!;
    expect(within(head as HTMLElement).getByRole("link", { name: "Додати дані з файлів" })).toBeTruthy();
    const add = within(head as HTMLElement).getByRole("button", { name: "Додати рахунок" });
    // UX-09 (ux-guide 7.2), FIN-01@poc FR 23: light, the dark «Додати» of the top bar stays the only dark one.
    expect(add.className).toContain("ws-button-tonal");
    expect(within(head as HTMLElement).getAllByRole("button")).toHaveLength(1);
    expect(plain(filtersButton().textContent)).toBe("Фільтри");
    // CMP-60@poc AC1, AC3: the row has the search and «Фільтри» and nothing else; «Показати закриті» is in the panel.
    expect(within(toolbar()).getByRole("searchbox", { name: "Пошук рахунку" })).toBeTruthy();
    expect(within(toolbar()).queryByRole("button", { name: "Параметри" })).toBeNull();
    expect(
      within(toolbar())
        .getAllByRole("button")
        .map((b) => plain(b.textContent)),
    ).toEqual(["Фільтри"]);
    fireEvent.click(filtersButton());
    expect(
      within(panel())
        .getAllByRole("option", { name: "Показати закриті" })
        .map((i) => plain(i.textContent)),
    ).toEqual(["Показати закриті"]);
    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(document.activeElement).toBe(filtersButton());
    expect(screen.queryByRole("button", { name: /Колонки/ })).toBeNull();
    expect(screen.queryByText(/Змінити порядок/)).toBeNull();
    // The shell's own global «Додати» is outside the page; neither the header nor the toolbar has an unnamed one.
    expect(within(head as HTMLElement).queryByRole("button", { name: /^\+?\s*Додати$/ })).toBeNull();
    expect(within(toolbar()).queryByRole("button", { name: /^\+?\s*Додати$/ })).toBeNull();
  });
});

describe("FIN-12@poc AC18: filters and sort of the accounts list", () => {
  it("FIN-12@poc AC18: «Валюта: UAH» gives «Фільтри · 1» and the chip «Валюта: UAH ×»; the panel has the rows «Тип», «Валюта», «Джерело»; only UAH accounts stay, sorted by «Баланс» with an arrow and aria-sort", async () => {
    open();
    await screen.findByText("Євро");
    fireEvent.click(filtersButton());
    const rows = ["Тип", "Валюта", "Джерело"].map((l) =>
      within(panel()).getByRole("button", { name: new RegExp(`^${l}:`) }),
    );
    expect(rows).toHaveLength(3);
    fireEvent.click(rows[1]!);
    const list = screen.getByRole("listbox", { name: "Валюта" });
    fireEvent.click(within(list).getByRole("option", { name: "UAH" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Застосувати" }));
    await waitFor(() => expect(plain(filtersButton().textContent)).toBe("Фільтри · 1"));
    expect([...document.querySelectorAll(".ws-filter-chip")].map((c) => plain(c.textContent))).toEqual([
      "Валюта: UAH",
    ]);
    expect(screen.getByRole("button", { name: "Прибрати фільтр: Валюта — UAH" })).toBeTruthy();
    expect(names().sort()).toEqual(["Велика гривня", "Мала гривня"]);
    const header = within(group("Готівкові")).getByRole("columnheader", { name: /Баланс/ });
    expect(header.getAttribute("aria-sort")).toBe("none");
    fireEvent.click(within(header).getByRole("button"));
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    expect(header.querySelector('[data-icon="chevron-up"]')).not.toBeNull();
    expect(names()).toEqual(["Мала гривня", "Велика гривня"]);
    fireEvent.click(within(header).getByRole("button"));
    expect(header.getAttribute("aria-sort")).toBe("descending");
    expect(names()).toEqual(["Велика гривня", "Мала гривня"]);
  });

  it("FIN-12@poc AC18: «Джерело: Імпорт» and the chip's «×» — one filter at a time, removing the chip restores the list; Escape closes the panel and focus returns to «Фільтри»", async () => {
    open();
    await screen.findByText("Євро");
    fireEvent.click(filtersButton());
    fireEvent.click(within(panel()).getByRole("button", { name: /^Джерело:/ }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Джерело" })).getByRole("option", { name: "Імпорт" }),
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "Застосувати" }));
    await waitFor(() => expect(names()).toEqual(["Велика гривня"]));
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Джерело — Імпорт" }));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(filtersButton());
    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(document.activeElement).toBe(filtersButton());
  });

  it("FIN-12@poc AC18: a filter that matches no account says so, and «Фільтри» stays to change it", async () => {
    renderAt("#/money/accounts", api([euro]).client);
    await screen.findByText("Євро");
    fireEvent.click(filtersButton());
    fireEvent.click(within(panel()).getByRole("button", { name: /^Джерело:/ }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Джерело" })).getByRole("option", { name: "Імпорт" }),
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "Застосувати" }));
    await screen.findByText("Немає рахунків за цими фільтрами");
    expect(filtersButton()).toBeTruthy();
  });
});

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-12@poc AC18: the sort by «Баланс» compares decimals exactly", () => {
  it("FIN-12@poc AC18: -120000.00 < -1200.00 < 0.1 < 0.10001, with no floating point", () => {
    expect(compareDecimal("-120000.00", "-1200.00")).toBe(-1);
    expect(compareDecimal("-1200.00", "0.1")).toBe(-1);
    expect(compareDecimal("0.1", "0.10001")).toBe(-1);
    expect(compareDecimal("1.10", "1.1")).toBe(0);
    expect(compareDecimal("9007199254740993.01", "9007199254740993.00")).toBe(1);
  });
});

describe("CMP-60@poc AC1, CMP-32@poc AC4: the panel above the accounts list (board П-5)", () => {
  it("CMP-60@poc AC1: the search is the first control of the row and narrows the list by the account's name; no match gives the note of an empty result", async () => {
    open();
    await screen.findByText("Євро");
    const search = within(toolbar()).getByRole("searchbox", { name: "Пошук рахунку" });
    expect(toolbar().querySelector("input, button")).toBe(search);
    fireEvent.change(search, { target: { value: "мала" } });
    expect(names()).toEqual(["Мала гривня"]);
    fireEvent.change(search, { target: { value: "немає такого" } });
    expect(screen.getByText("Немає рахунків за цими фільтрами")).toBeTruthy();
  });

  it("CMP-32@poc AC4: an applied filter makes the chip row under the toolbar, not in its row, with «Скинути все» last; without filters there is no such row", async () => {
    const { container } = open();
    await screen.findByText("Євро");
    expect(container.querySelector(".ws-filter-chiprow")).toBeNull();
    fireEvent.click(filtersButton());
    fireEvent.click(within(panel()).getByRole("button", { name: /^Валюта:/ }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Валюта" })).getByRole("option", { name: "UAH" }),
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "Застосувати" }));
    const row = await waitFor(() => {
      const r = container.querySelector<HTMLElement>(".ws-list-panel__chips .ws-filter-chiprow");
      expect(r).toBeTruthy();
      return r!;
    });
    expect(toolbar().contains(row)).toBe(false);
    expect(row.lastElementChild!.textContent).toBe("Скинути все");
  });
});

describe("FIN-01@poc FR 23 long texts (PR 1464, 1280 px check)", () => {
  it("FIN-01@poc FR 23: an account name with no spaces breaks inside its cell instead of widening the page", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "accounts.css"), "utf8");
    const rule = (selector: string) =>
      css.match(
        new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
      )?.[1] ?? "";
    expect(rule(".accounts-name strong")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".accounts-name")).toMatch(/min-inline-size:\s*0/);
    expect(rule(".accounts-name-cell")).toMatch(/min-inline-size:\s*0/);
  });
});
