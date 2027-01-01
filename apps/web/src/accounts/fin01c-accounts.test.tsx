import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import { contrastRatio, colors, layout } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Reply,
  withTestSpace,
} from "../auth/testing.tsx";
import type { Account, AccountsSummary } from "./api.ts";
import { findLoadError } from "../testing/findError.ts";

/**
 * FIN-01@poc c) and GRID-02@poc — S-050 «Рахунки» and S-051 «Додати рахунок» on `GET /v1/accounts` and
 * `GET /v1/accounts/summary` (canvas PocMoneyAccounts, PocMoneyAccountsStale, PocMoneyAddAcc and their «Тексти»
 * boards). Synthetic accounts only.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "accounts.css"), "utf8").replace(
  /\s+/g,
  " ",
);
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

const current = account({
  name: "Щоденний",
  institution: { name: "Ощадбанк", country: "UA" },
  number: { last4: "4417", masked: "••4417" },
});
const hryvnia = account({
  name: "Скарбничка",
  kind: "savings",
  institution: { name: "ПриватБанк", country: "UA" },
  number: { last4: "1180", masked: "••1180" },
  source: "import",
  updatedOn: "2026-10-31",
  inProfileCurrency: { total: eur("18880.00"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency: "UAH",
      amount: uah("829680.00"),
      equivalent: eur("18880.00"),
      rateDate: "2026-11-02",
      approximate: false,
      restricted: false,
    },
  ],
});
const multi = account({
  name: "Мультивалютний",
  institution: { name: "Wise", country: "BE" },
  inProfileCurrency: { total: eur("1094.62"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency: "EUR",
      amount: eur("1000.00"),
      equivalent: eur("1000.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
    {
      currency: "UAH",
      amount: uah("4300.00"),
      equivalent: eur("94.62"),
      rateDate: "2026-11-02",
      approximate: false,
      restricted: false,
    },
  ],
});
const card = account({
  name: "Кредитна",
  kind: "credit-card",
  group: "credit",
  number: { last4: "9021", masked: "••9021" },
  inProfileCurrency: { total: eur("-1200.00"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency: "EUR",
      amount: eur("-1200.00"),
      equivalent: eur("-1200.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  creditCard: {
    creditLimit: eur("5000.00"),
    debt: eur("1200.00"),
    available: eur("3800.00"),
    gracePeriodDays: null,
  },
});
const mortgage = account({
  name: "Іпотека",
  kind: "loan",
  group: "credit",
  inProfileCurrency: { total: eur("-120000.00"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency: "EUR",
      amount: eur("-120000.00"),
      equivalent: eur("-120000.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  loan: {
    annualRate: "4.2",
    monthlyPayment: eur("650.00"),
    rateVariable: false,
    debt: eur("120000.00"),
    termsMissing: false,
  },
});
const closed = account({ name: "Старий", status: "closed", closedOn: "2026-09-30" });

function summary(
  over: Partial<AccountsSummary["moneyTogether"]> = {},
  credit = { card: "0.00", loan: null as string | null },
  cash: string | null = "30280.00",
): AccountsSummary {
  return {
    currency: "EUR",
    cash: { total: cash === null ? null : eur(cash), approximate: false, unavailableCount: 0 },
    moneyTogether: {
      total: eur("30280.00"),
      approximate: false,
      unavailableCount: 0,
      staleRateCount: 0,
      rate: { source: "NBU", date: "2026-11-02" },
      breakdown: [
        {
          currency: "UAH",
          amount: uah("829680.00"),
          equivalent: eur("18880.00"),
          rateDate: "2026-11-02",
          approximate: false,
          restricted: false,
          percent: 62,
        },
        {
          currency: "EUR",
          amount: eur("11400.00"),
          equivalent: eur("11400.00"),
          rateDate: null,
          approximate: false,
          restricted: false,
          percent: 38,
        },
      ],
      ...over,
    },
    credit: {
      cardDebt: { total: eur(credit.card), approximate: false, unavailableCount: 0 },
      loanDebt: {
        total: credit.loan === null ? null : eur(credit.loan),
        approximate: false,
        unavailableCount: 0,
      },
    },
    sources: { import: 1, manual: 3 },
    netWorth: { total: eur("0.00"), approximate: false, unavailableCount: 0 },
    hidden: { cash: 0, credit: 0 },
  };
}

type Handler = Reply | ((query: string) => Reply | Promise<Reply>);

/** A fake API on the app's origin for the two reads of the page; `queries` records each list request's query. */
function api(items: Account[], sum: AccountsSummary = summary(), over: Record<string, Handler> = {}) {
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

const heading = () => screen.getByRole("heading", { level: 1 });
const group = (name: string) => screen.getByRole("region", { name });
const rowOf = (name: string) => screen.getByText(name).closest("tr")!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

/** CMP-60@poc AC3: «Показати закриті» is a group of the «Фільтри» panel; the list changes on «Застосувати». */
function showClosed() {
  fireEvent.click(screen.getByRole("button", { name: /^Фільтри/ }));
  const dialog = screen.getByRole("dialog", { name: "Фільтри" });
  fireEvent.click(within(dialog).getByRole("option", { name: "Показати закриті" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Застосувати" }));
}

describe("FIN-01@poc c) S-050 «Рахунки»", () => {
  it("FIN-01@poc AC5: groups «Готівкові» and «Кредитні»; each row shows institution, currency, balance in the profile currency with the account's own amount under it, last update and source", async () => {
    renderAt("#/money/accounts", api([current, hryvnia, card]).client);
    expect(plain(heading().textContent)).toBe("Рахунки");
    await screen.findByText("Скарбничка");
    expect(within(group("Готівкові")).getAllByRole("row")).toHaveLength(3);
    expect(within(group("Кредитні")).getAllByRole("row")).toHaveLength(2);
    const cols = within(group("Готівкові"))
      .getAllByRole("columnheader")
      .map((c) => plain(c.textContent).replace(/[↕▲▼]/g, ""));
    expect(cols).toEqual(["Рахунок", "Тип", "Валюта", "Джерело", "Баланс, EUR", "Субрахунки"]);
    const row = rowOf("Скарбничка");
    expect(plain(row.textContent)).toContain("··1180");
    expect(plain(row.textContent)).toContain("ПриватБанк");
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => plain(c.textContent));
    expect(cells[1]).toBe("Ощадний");
    expect(cells[2]).toBe("UAH");
    expect(cells[3]).toBe("Імпорт31 жовт.");
    expect(cells[4]).toBe("18 880,00 €829 680,00 ₴");
    // An account in the profile currency shows one amount only (FR 14).
    expect(
      within(rowOf("Щоденний"))
        .getAllByRole("cell")
        .map((c) => plain(c.textContent))[4],
    ).toBe("0,00 €");
    expect(within(rowOf("Щоденний")).getAllByRole("cell")[3]!.textContent).toContain("Вручну");
  });

  it("FIN-01@poc FR 14: no «Підключення» tab, no «Банк» source and no connection rows — accounts come by import or by hand", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByText(/Підключ/)).toBeNull();
    expect(screen.queryByText("Банк")).toBeNull();
  });

  it("FIN-01@poc AC12: «Гроші разом» 30 280,00 € with «курс НБУ на 2 лист. 2026 р.», two segments and the legend «UAH 829 680,00 ₴ · ≈ 18 880,00 € · 62 %» and «EUR 11 400,00 € · 38 %»", async () => {
    renderAt("#/money/accounts", api([current, hryvnia]).client);
    const card = await screen.findByRole("region", { name: "Гроші разом" });
    await within(card).findByText(/30 280,00/);
    expect(plain(card.textContent)).toContain("курс НБУ на 2 лист. 2026 р.");
    expect(plain(within(card).getByText(/30 280,00/).textContent)).toBe("30 280,00 €");
    expect(card.querySelectorAll(".accounts-bar-part")).toHaveLength(2);
    const legend = within(card)
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(legend).toEqual(["UAH 829 680,00 ₴≈ 18 880,00 € · 62 %", "EUR 11 400,00 €38 %"]);
  });

  it("VAL-05@accounts AC17: with an average central-bank rate the caption names it, not the NBU", async () => {
    renderAt(
      "#/money/accounts",
      api([current, hryvnia], summary({ rate: { source: "FRANKFURTER", date: "2026-11-02" } })).client,
    );
    const card = await screen.findByRole("region", { name: "Гроші разом" });
    await within(card).findByText(/30 280,00/);
    expect(plain(card.textContent)).toContain("курс на 2 лист. 2026 р. (зокрема середній курс центробанків)");
    expect(card.textContent).not.toContain("НБУ");
  });

  it("FIN-01@poc FR 18: the profile currency has no equivalent in the legend; without any conversion the caption names no rate", async () => {
    const onlyEur = summary({
      rate: null,
      total: eur("11400.00"),
      breakdown: [
        {
          currency: "EUR",
          amount: eur("11400.00"),
          equivalent: eur("11400.00"),
          rateDate: null,
          approximate: false,
          restricted: false,
          percent: 100,
        },
      ],
    });
    renderAt("#/money/accounts", api([current], onlyEur).client);
    const card = await screen.findByRole("region", { name: "Гроші разом" });
    await waitFor(() =>
      expect(plain(card.querySelector(".accounts-total")?.textContent)).toContain("11 400,00"),
    );
    expect(plain(card.textContent)).toContain("готівкові мінус кредитні · у валюті профілю EUR");
    expect(plain(card.textContent)).not.toContain("курс НБУ");
    expect(card.textContent).not.toContain("≈");
  });

  it("VAL-05@accounts AC17: the stale-rate banner of an average central-bank rate names it, not the NBU", async () => {
    const stale = summary({
      approximate: true,
      staleRateCount: 1,
      rate: { source: "FRANKFURTER", date: "2026-11-01" },
      breakdown: [
        {
          currency: "UAH",
          amount: uah("829680.00"),
          equivalent: eur("18880.00"),
          rateDate: "2026-11-01",
          approximate: true,
          restricted: false,
          percent: 100,
        },
      ],
    });
    renderAt("#/money/accounts", api([hryvnia], stale).client);
    const banner = await screen.findByText("Частина даних не оновлена");
    const text = plain(banner.closest<HTMLElement>("[role]")!.textContent);
    expect(text).toContain("Курс на сьогодні ще не отримано");
    expect(text).toContain("1 лист. 2026 р.");
    expect(text).not.toContain("НБУ");
  });

  it("FIN-01@poc EC1, DS-07@poc FR 3, DS-03@poc FR 10: no rate for today — the total and the converted amounts show «≈», and the polite «!» banner names the rate's date and closes with «Закрити банер»", async () => {
    const stale = summary({
      approximate: true,
      staleRateCount: 1,
      rate: { source: "NBU", date: "2026-11-01" },
      breakdown: [
        {
          currency: "UAH",
          amount: uah("829680.00"),
          equivalent: eur("18880.00"),
          rateDate: "2026-11-01",
          approximate: true,
          restricted: false,
          percent: 62,
        },
        {
          currency: "EUR",
          amount: eur("11400.00"),
          equivalent: eur("11400.00"),
          rateDate: null,
          approximate: false,
          restricted: false,
          percent: 38,
        },
      ],
    });
    const old = { ...hryvnia, inProfileCurrency: { ...hryvnia.inProfileCurrency, approximate: true } };
    renderAt("#/money/accounts", api([old], stale).client);
    const card = await screen.findByRole("region", { name: "Гроші разом" });
    expect(plain((await within(card).findByText(/30 280,00/)).textContent)).toBe("≈ 30 280,00 €");
    expect(plain(within(rowOf("Скарбничка")).getAllByRole("cell")[4]!.textContent)).toBe(
      "≈ 18 880,00 €829 680,00 ₴",
    );
    const banner = screen.getByText("Частина даних не оновлена").closest<HTMLElement>("[role]")!;
    // DS-07@poc FR 3, DS-03@poc FR 10 (CMP-19 on the screen): a polite «!» banner, the heading and the wrapped text.
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.getAttribute("data-tone")).toBe("warning");
    expect(plain(banner.textContent)).toContain(
      "Суми у валюті профілю показано за курсом на 1 лист. 2026 р.",
    );
    fireEvent.click(within(banner).getByRole("button", { name: "Закрити банер" }));
    expect(screen.queryByText("Частина даних не оновлена")).toBeNull();
  });

  it("FIN-01@poc FR 21: «Джерела даних» counts the active accounts by «Імпорт виписок» and «Вручну»", async () => {
    renderAt("#/money/accounts", api([current]).client);
    const card = await screen.findByRole("region", { name: "Джерела даних" });
    await within(card).findByText("4 активні рахунки");
    expect(plain(card.textContent)).toContain("Імпорт виписок1 рахунок");
    expect(plain(card.textContent)).toContain("Вручну3 рахунки");
    expect(screen.queryByText("Керувати підключеннями")).toBeNull();
  });

  it("FIN-12@poc FR 1: the «Готівкові» header shows the group's total from the API (#424) — no sum made in the browser", async () => {
    renderAt(
      "#/money/accounts",
      api([current, card], summary({ total: eur("31480.00") }, { card: "1200.00", loan: null }, "32680.00"))
        .client,
    );
    const cashGroup = await screen.findByRole("region", { name: "Готівкові" });
    await within(cashGroup).findByText("32 680,00 €", { selector: ".accounts-group-sum p" });
    cleanup();
    renderAt("#/money/accounts", api([current], summary({}, undefined, null)).client);
    const withoutRate = await screen.findByRole("region", { name: "Готівкові" });
    await within(withoutRate).findByText(/активн/);
    expect(withoutRate.querySelector(".accounts-group-sum")).toBeNull();
  });

  it("FIN-01@poc AC13: the «Кредитні» header shows the card debt 1 200,00 €; the card's row shows the limit 5 000,00 € and 3 800,00 € available (FLW-17@poc EC3)", async () => {
    renderAt("#/money/accounts", api([current, card], summary({}, { card: "1200.00", loan: null })).client);
    const credit = await screen.findByRole("region", { name: "Кредитні" });
    await within(credit).findByText("−1 200,00 €", { selector: ".accounts-group-sum p" });
    expect(plain(credit.querySelector("header")!.textContent)).toContain("заборгованість · 1 рахунок");
    expect(plain(rowOf("Кредитна").textContent)).toContain("Ліміт 5 000,00 € · доступно 3 800,00 €");
    expect(within(rowOf("Кредитна")).getAllByRole("cell")[1]!.textContent).toBe("Кредитна картка");
  });

  it("FIN-01@poc AC18: a loan «Іпотека» sits in «Кредитні» with −120 000,00 € and «4,2 % · 650,00 € / міс.», the header adds «Кредити: −120 000,00 €» (FLW-17@poc EC1)", async () => {
    renderAt("#/money/accounts", api([mortgage], summary({}, { card: "0.00", loan: "120000.00" })).client);
    const credit = await screen.findByRole("region", { name: "Кредитні" });
    const row = rowOf("Іпотека");
    expect(plain(row.textContent)).toContain("4,2 % · 650,00 € / міс.");
    expect(plain(row.textContent)).toContain("−120 000,00 €");
    expect(plain(row.textContent)).not.toContain("Ліміт");
    await within(credit).findByText("Кредити: −120 000,00 €");
  });

  it("FIN-01@poc FR 19: a loan and a credit card in one group have the same sign — both rows with one minus, «Кредити: −120 000,00 €» with one minus, no «−−» (#1126)", async () => {
    renderAt(
      "#/money/accounts",
      api([card, mortgage], summary({}, { card: "1200.00", loan: "120000.00" })).client,
    );
    const credit = await screen.findByRole("region", { name: "Кредитні" });
    await within(credit).findByText("Кредити: −120 000,00 €");
    expect(plain(rowOf("Кредитна").textContent)).toContain("−1 200,00 €");
    expect(plain(rowOf("Іпотека").textContent)).toContain("−120 000,00 €");
    expect(plain(credit.textContent)).not.toContain("−−");
  });

  it("FIN-01@poc FR 19: the group heading is plain text — no «›» and no «Скоро»", async () => {
    renderAt("#/money/accounts", api([current, card]).client);
    const credit = await screen.findByRole("region", { name: "Кредитні" });
    const title = within(credit).getByRole("heading", { level: 2 });
    expect(plain(title.textContent)).toBe("Кредитні");
    expect(title.querySelector("a")).toBeNull();
    expect(screen.queryByText(/Скоро/)).toBeNull();
    expect(screen.queryByText("›")).toBeNull();
  });

  it("FIN-01@poc FR 13: a multi-currency account is one row «2 валюти» in the profile currency that opens its sub-accounts, each with the equivalent and its own amount under it", async () => {
    renderAt("#/money/accounts", api([multi]).client);
    await screen.findByText("Мультивалютний");
    const row = rowOf("Мультивалютний");
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => plain(c.textContent));
    expect(cells[2]).toBe("2 валюти");
    expect(cells[4]).toBe("1 094,62 €");
    expect(screen.queryByText("Субрахунок")).toBeNull();
    const toggle = within(row).getByRole("button", { name: "Показати субрахунки" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Сховати субрахунки");
    const subs = screen.getAllByText("Субрахунок").map((c) => c.closest("tr")!);
    expect(subs.map((r) => plain(r.textContent))).toEqual([
      "СубрахунокEUR1 000,00 €1 000,00 €",
      "СубрахунокUAH94,62 €4 300,00 ₴",
    ]);
    for (const r of subs) expect(toggle.getAttribute("aria-controls")).toContain(r.id);
  });

  it("GRID-00@poc FR 31: optional detail takes the least room — a multi-currency account is one line, its sub-accounts stay out of the page until the user opens them, and closing them takes them away again", async () => {
    renderAt("#/money/accounts", api([multi]).client);
    await screen.findByText("Мультивалютний");
    const row = rowOf("Мультивалютний");
    const toggle = within(row).getByRole("button", { name: "Показати субрахунки" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll(".accounts-subrow")).toHaveLength(0);
    fireEvent.click(toggle);
    expect(document.querySelectorAll(".accounts-subrow")).toHaveLength(2);
    fireEvent.click(within(row).getByRole("button", { name: "Сховати субрахунки" }));
    expect(document.querySelectorAll(".accounts-subrow")).toHaveLength(0);
  });

  it("GRID-00@poc FR 32, CMP-60@poc AC3: the list's controls («Фільтри» with «Показати закриті») stand in the toolbar right above the list, not in the page header or the shell menu; no «Параметри» button", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
    const options = screen.getByRole("button", { name: /^Фільтри/ });
    const toolbar = options.closest(".accounts-toolbar")!;
    expect(toolbar).toBeTruthy();
    expect(toolbar.parentElement!.classList.contains("accounts-grid")).toBe(true);
    expect(options.closest(".accounts-head")).toBeNull();
    expect(options.closest("nav, header")).toBeNull();
    // The list it configures comes right after the toolbar in the same grid, with nothing in between.
    expect(toolbar.parentElement!.contains(rowOf("Щоденний"))).toBe(true);
    expect(toolbar.nextElementSibling).toBe(rowOf("Щоденний").closest(".accounts-group"));
  });

  it("FIN-01@poc AC4: the list shows the multi-currency account 1 000 EUR + 4 300 UAH as one row in EUR; opening it shows 1 000 EUR and 4 300 UAH", async () => {
    renderAt("#/money/accounts", api([multi]).client);
    await screen.findByText("Мультивалютний");
    expect(screen.getAllByText("Мультивалютний")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Показати субрахунки" }));
    expect(screen.getByText("1 000,00 €", { selector: ".accounts-subrow .accounts-small" })).toBeTruthy();
    expect(screen.getByText("4 300,00 ₴", { selector: ".accounts-subrow .accounts-small" })).toBeTruthy();
  });

  it("FIN-01@poc AC24: a credit card with a 5 000,00 € limit, 1 200,00 € debt and a 55-day grace period shows «пільговий період 55 днів» without a date; a card with no grace period shows none", async () => {
    const withGrace = account({
      ...card,
      name: "Кредитна з пільговим",
      creditCard: { ...card.creditCard!, gracePeriodDays: 55 },
    });
    const without = account({
      ...card,
      name: "Кредитна без пільгового",
      creditCard: { ...card.creditCard!, gracePeriodDays: null },
    });
    renderAt("#/money/accounts", api([withGrace, without]).client);
    const row = (await screen.findByText("Кредитна з пільговим")).closest("tr")!;
    expect(plain(row.textContent)).toContain(
      "Ліміт 5 000,00 € · доступно 3 800,00 € · пільговий період 55 днів",
    );
    expect(row.textContent).not.toMatch(/\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{4}-\d{2}-\d{2}/);
    const bare = screen.getByText("Кредитна без пільгового").closest("tr")!;
    expect(bare.textContent).not.toContain("пільговий період");
  });

  it("FIN-01@poc AC14: an account without transactions for 120 days has no «Неактивний» mark and shows as active", async () => {
    const quiet = account({ name: "Тихий", updatedOn: "2026-07-01" });
    renderAt("#/money/accounts", api([quiet]).client);
    await screen.findByText("Тихий");
    expect(screen.queryByText(/Неактивн/)).toBeNull();
    expect(screen.queryByText("Закритий")).toBeNull();
    expect(plain(group("Готівкові").textContent)).toContain("1 активний рахунок");
  });

  it("FIN-01@poc FR 22: closed accounts appear only through «Фільтри» → «Показати закриті», marked «Закритий»", async () => {
    const { client, queries } = api([current, closed]);
    renderAt("#/money/accounts", client);
    await screen.findByText("Щоденний");
    expect(screen.queryByText("Старий")).toBeNull();
    const options = screen.getByRole("button", { name: /^Фільтри/ });
    expect(options.getAttribute("aria-haspopup")).toBe("dialog");
    showClosed();
    await screen.findByText("Старий");
    expect(within(rowOf("Старий")).getByText("Закритий")).toBeTruthy();
    expect(queries.some((q) => q.includes("includeClosed=true"))).toBe(true);
    // It is an applied filter: «Фільтри · 1» and the chip «Показати закриті ×»; the focus is back on the button.
    expect(plain(options.textContent)).toBe("Фільтри · 1");
    expect(screen.getByRole("button", { name: "Прибрати фільтр: Показ — Показати закриті" })).toBeTruthy();
    expect(document.activeElement).toBe(options);
    fireEvent.click(options);
    expect(
      within(screen.getByRole("dialog", { name: "Фільтри" }))
        .getByRole("option", { name: "Показати закриті" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("FIN-01@poc «Стани інтерфейсу»: with «Показати закриті» and no closed accounts the list says «Закритих рахунків немає»", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    showClosed();
    expect(await screen.findByText("Закритих рахунків немає")).toBeTruthy();
  });

  it("FIN-01@poc FR 22: when every account is closed, «Фільтри» → «Показати закриті» still reaches them", async () => {
    renderAt("#/money/accounts", api([closed], summary({ total: null, breakdown: [], rate: null })).client);
    await waitFor(() => expect(document.querySelector(".accounts-loading")).toBeNull());
    showClosed();
    expect(await screen.findByText("Старий")).toBeTruthy();
    expect(within(rowOf("Старий")).getByText("Закритий")).toBeTruthy();
    // Closed accounts are not «no accounts yet».
    expect(screen.queryByText("Рахунків ще немає")).toBeNull();
  });

  it("FIN-01@poc «Стани інтерфейсу»: loading shows the skeleton of the list", () => {
    renderAt("#/money/accounts", fakeApi({ "GET /v1/accounts": () => new Promise<Reply>(() => {}) }).client);
    expect(document.querySelector(".accounts-loading [aria-busy='true']")).not.toBeNull();
  });

  it("FIN-01@poc «Стани інтерфейсу»: an error says «Не вдалося завантажити рахунки» with «Спробувати ще раз» and the code; retrying loads the list", async () => {
    let fail = true;
    renderAt(
      "#/money/accounts",
      api([current], summary(), {
        "/v1/accounts": () =>
          fail ? problem(500, "INTERNAL") : { status: 200, body: { items: [current], nextCursor: null } },
      }).client,
    );
    const alert = await findLoadError();
    expect(plain(alert.textContent)).toContain("✕ Помилка");
    expect(plain(alert.textContent)).toContain("Не вдалося завантажити рахунки.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByText("Щоденний")).toBeTruthy();
  });

  it("FIN-01@poc «Стани інтерфейсу»: a failed «Гроші разом» keeps the rest of the page working", async () => {
    renderAt(
      "#/money/accounts",
      api([current], summary(), { "/v1/accounts/summary": problem(500, "INTERNAL") }).client,
    );
    await screen.findByText("Щоденний");
    const card = screen.getByRole("region", { name: "Гроші разом" });
    expect(plain((await findLoadError(card)).textContent)).toContain(
      "Не вдалося показати картку. Решта сторінки працює.",
    );
    expect(within(card).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });

  it("GRID-02@main-flows EC1, UX-09@main-flows FR 3, GRID-02@poc EC1, GRID-02@main-flows AC1: no accounts — «Рахунків ще немає» with the main action «Додати дані з файлів» that opens the wizard and the second «Додати рахунок вручну»", async () => {
    renderAt("#/money/accounts", api([]).client);
    const empty = await screen.findByRole("region", { name: "Рахунків ще немає" });
    expect(plain(empty.textContent)).toContain(
      "Рахунки створяться з файлів — нічого не треба готувати заздалегідь.",
    );
    expect(within(empty).getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe(
      "#/import",
    );
    // CMP-01 AC1: one primary button on the screen, the board's «Додати дані з файлів»; the header pair is not shown.
    expect(
      document.querySelectorAll(
        "main .ws-button-primary, #main .ws-button-primary, [role=main] .ws-button-primary",
      ),
    ).toHaveLength(1);
    expect(within(empty).getByRole("link", { name: "Додати дані з файлів" }).className).toContain(
      "ws-button-primary",
    );
    expect(screen.getAllByRole("link", { name: "Додати дані з файлів" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Додати рахунок" })).toBeNull();
    fireEvent.click(within(empty).getByRole("button", { name: "Додати рахунок вручну" }));
    expect(await screen.findByRole("dialog", { name: "Додати рахунок" })).toBeTruthy();
  });

  it("FIN-01@poc FR 22, ux-guide 11.9: no accounts at all — no search and no «Фільтри» over the empty state", async () => {
    renderAt("#/money/accounts", api([]).client);
    await screen.findByRole("region", { name: "Рахунків ще немає" });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Фільтри/ })).toBeNull();
  });

  it("FIN-01@poc «Права доступу»: Owner sees the accounts and balances, and «Додати рахунок» is active", async () => {
    renderAt("#/money/accounts", api([current, hryvnia]).client);
    await screen.findByText("Скарбничка");
    const add = screen.getAllByRole("button", { name: "Додати рахунок" })[0]!;
    expect(add.getAttribute("aria-disabled")).toBeNull();
  });

  it("FIN-01@poc «Бізнес-правила»: a number with letters in its last 4 characters is masked «··AB12»; the full number is never shown", async () => {
    const iban = account({ name: "Revolut", number: { last4: "AB12", masked: "••AB12" } });
    renderAt("#/money/accounts", api([iban]).client);
    await screen.findByText("Revolut");
    expect(plain(rowOf("Revolut").textContent)).toContain("··AB12");
  });

  it("FIN-01@poc «Стани інтерфейсу»: the error title, the banner and the muted text keep their contrast", () => {
    const ratio = (fg: keyof typeof colors, bg: keyof typeof colors) =>
      contrastRatio(colors[fg].light, colors[bg].light);
    // «✕ Помилка» on the card, the stale-rate banner, muted text on the sub-rows and on the cards.
    expect(ratio("loss", "surface-200")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("on-warning", "tint-warning")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("ink-muted", "surface-100")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("ink-muted", "surface-200")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("FIN-01@poc S-051 «Додати рахунок»", () => {
  it("UX-09@main-flows FR 3, FLW-17@main-flows AC1, FIN-01@poc AC16: «Додати рахунок» opens the choice: «Додати дані з файлів» («Рекомендовано») first, then «Додати вручну»; no «Підключити банк» (FLW-17@poc AC1)", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    const opener = screen.getByRole("button", { name: "Додати рахунок" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Додати рахунок" });
    const ways = within(dialog).getAllByRole("link");
    expect(ways.map((w) => plain(w.textContent))).toEqual([
      "Додати дані з файлів" +
        "iРекомендовано" +
        "CSV, TSV, XLSX, XLS — рахунок визначиться з файлу, транзакції додадуться разом",
      "Додати вручну" + "Готівка, депозит, кредит або банк — назва, валюта і залишок",
    ]);
    expect(within(dialog).queryByText(/Підключити банк/)).toBeNull();
    expect(ways[0]!.getAttribute("href")).toBe("#/import");
    expect(ways[1]!.getAttribute("href")).toBe("#/money/accounts/new");
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("FIN-01@poc FR 24: «Додати вручну» opens the form «Новий рахунок»", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    fireEvent.click(screen.getByRole("button", { name: "Додати рахунок" }));
    const dialog = await screen.findByRole("dialog", { name: "Додати рахунок" });
    expect(within(dialog).getByRole("button", { name: "Закрити" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("link", { name: /Додати вручну/ }));
    // S-052 opens over «Рахунки» (FIN-01@poc c2).
    expect(await screen.findByRole("dialog", { name: "Новий рахунок" })).toBeTruthy();
    expect(plain(heading().textContent)).toBe("Рахунки");
  });
});

describe("GRID-02@poc «Рахунки» page grid", () => {
  it("GRID-02@poc FR 1, AC1: header, then «Гроші разом» 8 + «Джерела даних» 4, then «Готівкові» and «Кредитні» on all 12 columns of Expanded", async () => {
    renderAt("#/money/accounts", api([current, card]).client);
    await screen.findByText("Кредитна");
    const grid = document.querySelector(".accounts-grid")!;
    const blocks = [...grid.children].map((c) =>
      c.className.split(" ").find((x) => x.startsWith("accounts-") && x !== "accounts-grid"),
    );
    expect(blocks).toEqual([
      "accounts-money",
      "accounts-sources",
      "accounts-toolbar",
      "accounts-group",
      "accounts-group",
    ]);
    expect(css).toContain(
      ".accounts-grid { display: grid; grid-template-columns: repeat(var(--ws-columns), minmax(0, 1fr)); gap: var(--ws-gutter);",
    );
    expect(css).toContain(".accounts-grid > * { grid-column: 1 / -1; }");
    expect(css).toMatch(
      /@media \(min-width: 1024px\) \{ \.accounts-grid > \.accounts-money \{ grid-column: span 8;[^}]*\} \.accounts-grid > \.accounts-sources \{ grid-column: span 4;/,
    );
    // No brokerage accounts in «Гроші»: only the two groups.
    expect(
      screen
        .getAllByRole("region")
        .map(
          (r) =>
            r.getAttribute("aria-labelledby") &&
            plain(document.getElementById(r.getAttribute("aria-labelledby")!)?.textContent),
        ),
    ).toEqual(["Гроші разом", "Джерела даних", "Готівкові", "Кредитні"]);
  });

  it("GRID-02@poc FR 7: the accounts table is a stack of cards below 520 px of its container — every cell carries its column heading, the wrapper is the container", async () => {
    renderAt("#/money/accounts", api([current, card]).client);
    await screen.findByText("Кредитна");
    const table = document.querySelector<HTMLTableElement>(".accounts-table")!;
    expect(table.parentElement!.classList.contains("ws-table-wrap")).toBe(true);
    const heads = [...table.querySelectorAll("thead th:not(:has(.ws-visually-hidden))")].map((th) =>
      plain(th.textContent),
    );
    const labels = [...table.querySelectorAll("tbody tr")[0]!.querySelectorAll("td")].map((td) =>
      td.getAttribute("data-label"),
    );
    // The card's captions are the column headings, not separate strings.
    for (const head of heads.filter((h) => !h.startsWith("Баланс"))) expect(labels).toContain(head);
    expect(labels.filter((l) => l !== null && l !== "")).toHaveLength(5);
    // The threshold is the container's `table-stack-below` (520 px, tokens.test.ts), not a window media query.
    const ui = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/ui/src/styles/components.css"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(ui).toContain(".ws-table-wrap { container-type: inline-size;");
    expect(ui).toContain(`@container (max-width: ${layout["table-stack-below"] - 1}px) { .ws-table thead {`);
    expect(ui).toContain("content: attr(data-label);");
  });

  it("GRID-02@poc FR 5: «Рахунки» has no «Підключення» tab and no tabs at all", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText("Підключення")).toBeNull();
  });

  it("GRID-02@main-flows FR 1, UX-09@main-flows FR 3, GRID-02@poc FR 14: the page names its main action — «Імпортувати виписку» and «Додати рахунок», no «+ Додати» or «…» in the header", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    const head = heading().closest(".accounts-head")!;
    const actions = [...head.querySelectorAll("a, button")].map((b) => plain(b.textContent));
    expect(actions).toEqual(["Додати дані з файлів", "Додати рахунок"]);
    // UX-09 (ux-guide 7.2): the main action of the header is tonal, not a second dark button.
    expect(head.querySelector(".ws-button-tonal")?.textContent).toBe("Додати рахунок");
    expect(head.querySelector(".ws-button-primary")).toBeNull();
  });

  it("GRID-02@poc FR 10, AC6: the list's columns are fixed — its own set, no «Колонки» button and no «Змінити порядок»", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    const heads = [...document.querySelectorAll(".accounts-table")]
      .flatMap((t) => [...t.querySelectorAll("thead th:not(:has(.ws-visually-hidden))")])
      .map((th) => plain(th.textContent).replace(/[↕▲▼]/g, ""));
    expect(heads).toEqual(["Рахунок", "Тип", "Валюта", "Джерело", "Баланс, EUR"]);
    expect(screen.queryByRole("button", { name: /Колонки/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
  });

  it("FIN-12@poc AC19, CMP-60@poc AC3: the toolbar above the table has the search and «Фільтри» (its panel offers «Показати закриті» and no «Змінити порядок»), no «Параметри»; the page header has no «…» button", async () => {
    renderAt("#/money/accounts", api([current]).client);
    await screen.findByText("Щоденний");
    const filters = screen.getByRole("button", { name: /^Фільтри/ });
    // The toolbar stands above the table it configures.
    const toolbar = filters.closest(".accounts-toolbar")!;
    expect(toolbar.nextElementSibling?.querySelector(".accounts-table")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
    fireEvent.click(filters);
    const panel = screen.getByRole("dialog", { name: "Фільтри" });
    expect(within(panel).getByRole("option", { name: "Показати закриті" })).toBeTruthy();
    expect(within(panel).queryByText(/Змінити порядок/)).toBeNull();
    expect(screen.queryByText(/Змінити порядок/)).toBeNull();
    fireEvent.keyDown(panel, { key: "Escape" });
    // No «…» (more actions) in the page header: only its two named actions.
    const head = heading().closest(".accounts-head")!;
    const controls = [...head.querySelectorAll("a, button")];
    expect(controls.map((b) => plain(b.textContent))).toEqual(["Додати дані з файлів", "Додати рахунок"]);
    for (const control of controls) {
      expect(plain(control.textContent)).not.toMatch(/…|\.\.\./);
      expect(control.getAttribute("aria-haspopup")).toBeNull();
      expect(control.getAttribute("aria-label") ?? "").not.toMatch(/Ще|Більше|Інші дії|…/);
    }
  });
});

describe("DS-08@ds: the main amount of «Рахунки» and of the account card", () => {
  it("DS-08@ds AC1: design v1 draws it without tracking, design v2 with the amount-xl tracking; the card is the size container of its fit", () => {
    expect(css).toMatch(/p\.accounts-total \.ws-amount-fit \{\s*letter-spacing: normal;/);
    expect(css).toMatch(
      /\[data-design="v2"\] p\.accounts-total \.ws-amount-fit \{\s*letter-spacing: var\(--ws-text-amount-xl-tracking\);/,
    );
    expect(css).toMatch(/p\.accounts-total \{\s*container-type: inline-size;/);
  });

  it("DS-05@poc FR3, DS-08@ds AC1: a total too long for its card switches to the abbreviated form; the full value stays in the accessible name", async () => {
    // jsdom has no layout: in the total's line every character is 10 px wide at full size and the line is 100 px.
    const boxWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!.get!;
    const boxRect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!
      .value as () => DOMRect;
    const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (
      this: Element,
    ) {
      return this.matches(".accounts-total") ? 100 : (boxWidth.call(this) as number);
    });
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (!this.matches(".accounts-total .ws-amount-fit__probe")) return boxRect.call(this);
      const scale = parseFloat((this as HTMLElement).style.fontSize) || 1;
      return { width: (this.textContent?.length ?? 0) * 10 * scale } as DOMRect;
    });
    try {
      renderAt("#/money/accounts", api([current], summary({ total: eur("12345678.90") })).client);
      const card = await screen.findByRole("region", { name: "Гроші разом" });
      const fit = () => card.querySelector(".accounts-total .ws-amount-fit")!;
      await waitFor(() =>
        expect(plain(fit().querySelector(".ws-amount:not(.ws-amount-fit__probe)")?.textContent)).toMatch(
          /12,35 млн €/,
        ),
      );
      expect(plain(fit().querySelector(".ws-visually-hidden")?.textContent)).toContain("12 345 678,90 €");
    } finally {
      width.mockRestore();
      rect.mockRestore();
    }
  });
});
