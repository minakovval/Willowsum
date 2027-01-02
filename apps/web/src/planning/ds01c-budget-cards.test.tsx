import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { methodStep } from "./budget-wizard.testing.ts";

/**
 * DS-01@poc AC14, AC15, AC21 (wave 3, row 19): the cards of «Бюджет» (S-121) and the budget wizard. Boards
 * PocPlanBudget, PocPlanBudgetIncome, PocPlanBudgetWiz3, texts PocPlanBudgetTexts. The figures are synthetic and the
 * server's (`GET /v1/budget/periods/{period}`); the screen adds up only the rows of «Дохід» it shows.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const G_DAILY = id(100);
const G_INCOME = id(101);

const category = (n: number, groupId: string, name: string, kind: "expense" | "income") => ({
  id: id(n),
  groupId,
  systemKey: null,
  kind,
  name,
  renamed: false,
  icon: "tag",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});

/** Eight income sources (AC15): the first five fit, the last three are «Інші · 3». */
const SOURCES: readonly { n: number; name: string; actual: string; plan: string }[] = [
  { n: 11, name: "Андрій, зарплата", actual: "3100.00", plan: "3100.00" },
  { n: 12, name: "Олена, зарплата", actual: "2500.00", plan: "2500.00" },
  { n: 13, name: "Андрій, фриланс", actual: "600.00", plan: "600.00" },
  { n: 14, name: "Оренда гаража", actual: "120.00", plan: "120.00" },
  { n: 15, name: "Кешбек monobank", actual: "14.30", plan: "15.00" },
  { n: 16, name: "Повернення за товар", actual: "25.00", plan: "0.00" },
  { n: 17, name: "Продаж на OLX", actual: "13.40", plan: "0.00" },
  { n: 18, name: "Відсотки на залишок", actual: "0.05", plan: "0.00" },
];

const TREE = {
  groups: [
    {
      id: G_DAILY,
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "x",
      categories: [category(1, G_DAILY, "Продукти", "expense")],
    },
    {
      id: G_INCOME,
      systemKey: null,
      kind: "income",
      name: "Доходи",
      renamed: false,
      tone: "x",
      categories: SOURCES.map((s) => category(s.n, G_INCOME, s.name, "income")),
    },
  ],
};

const summary = (unpaidRecurring: ReturnType<typeof eur> | null) => ({
  spent: eur("100.00"),
  limits: eur("400.00"),
  overspend: { amount: eur("0.00"), count: 0 },
  optionalLimits: eur("400.00"),
  mandatoryRemaining: eur("0.00"),
  unpaidRecurring,
  mandatoryNeeded: eur("0.00"),
  free: eur("300.00"),
});

const period = (over: Record<string, unknown> = {}) => ({
  period: "2026-11",
  mode: "current",
  currency: "EUR",
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
  groups: [
    {
      groupId: G_DAILY,
      categories: [
        {
          categoryId: id(1),
          groupId: G_DAILY,
          limit: eur("400.00"),
          mandatory: false,
          spent: eur("100.00"),
          remaining: eur("300.00"),
        },
      ],
    },
  ],
  incomeActual: eur("6372.75"),
  incomePlan: eur("6335.00"),
  incomeCategories: SOURCES.map((s) => ({
    categoryId: id(s.n),
    plan: eur(s.plan),
    actual: eur(s.actual),
    inBudgetCurrency: null,
  })),
  outsidePlan: { categories: [], total: eur("0.00") },
  plannedSavings: eur("0.00"),
  proportional: null,
  totals: { limits: eur("400.00"), spent: eur("100.00"), remaining: eur("300.00") },
  expectedPayments: {
    categories: [{ categoryId: id(1), amount: eur("209.49") }],
    total: eur("209.49"),
  },
  summary: summary(eur("209.49")),
  ...over,
});

const BUDGET = {
  budget: {
    id: "b0000000-0000-4000-8000-000000000001",
    createdOn: "2026-09-03",
    currency: "EUR",
    firstPeriod: "2026-09",
    incomePlan: eur("6335.00"),
    incomePlans: [],
    limits: [],
    proportional: null,
    version: 7,
  },
};

function openBudget(over: Parameters<typeof fakeApi>[0] = {}, hash = "#/planning/budget") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T10:00:00Z"));
  const api = fakeApi({
    "GET /v1/budget": { status: 200, body: BUDGET },
    "GET /v1/categories": { status: 200, body: TREE },
    "GET /v1/budget/periods/2026-11": { status: 200, body: period() },
    "GET /v1/recurring/months/2026-11": {
      status: 200,
      body: { month: "2026-11", from: "2026-11-01", to: "2026-11-30", items: [] },
    },
    ...over,
  });
  renderAt(hash, api.client);
  return api;
}

const card = (region: string) => document.querySelector<HTMLElement>(`[data-plan-region='${region}']`)!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DS-01@poc «Бюджет»: the cards of the top row", () => {
  it("DS-01@poc AC14: «Регулярні платежі» has the quiet «›» on the right of its heading with the tooltip «Відкрити «Регулярні платежі»» and no text link «Усі регулярні платежі ›»", async () => {
    openBudget();
    await screen.findByRole("table");
    const recurring = within(card("recurring")).getByRole("region", { name: "Регулярні платежі" });
    const heading = within(recurring).getByRole("heading", { level: 2, name: "Регулярні платежі" });
    const open = within(recurring).getByRole("link", { name: "Відкрити «Регулярні платежі»" });
    expect(open.getAttribute("href")).toBe("#/planning/recurring");
    // A quiet icon button: the «›» icon only, in the heading row, after the title (also in the Tab order).
    expect(open.className).toContain("ws-icon-button");
    expect(plain(open.textContent).trim()).toBe("");
    expect(open.querySelector("svg")).not.toBeNull();
    expect(heading.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(open.closest(".bud-card-head")).toBe(heading.closest(".bud-card-head"));
    fireEvent.focus(open);
    expect(plain((await screen.findByRole("tooltip")).textContent)).toBe("Відкрити «Регулярні платежі»");
    // No text link in the body or the footer of the card.
    expect(within(recurring).getAllByRole("link")).toHaveLength(1);
    expect(plain(recurring.textContent)).not.toMatch(/Усі регулярні платежі|›/);
    // The body: the month's expected regular payments as the budget gives them (BUD-02 FR 16).
    expect(plain(recurring.textContent)).toContain("209 €");
  });

  it("DS-01@poc AC14: a press anywhere on the card «Регулярні платежі» opens its page: its one «›» link is stretched over the card", async () => {
    openBudget();
    await screen.findByRole("table");
    const region = card("recurring");
    const link = within(region).getByRole("link", { name: "Відкрити «Регулярні платежі»" });
    // One real link, inside the card it covers; no nested controls, the other cards of the row lead nowhere.
    expect(region.classList.contains("ws-card")).toBe(true);
    expect(link.classList.contains("ws-card-link")).toBe(true);
    expect(link.querySelector("a, button")).toBeNull();
    expect(card("income").querySelector(".ws-card-link")).toBeNull();
    expect(card("spendable").querySelector(".ws-card-link")).toBeNull();
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "cardLink.css"), "utf8").replace(
      /\s+/g,
      " ",
    );
    expect(css).toContain(".ws-card:has(.ws-card-link) { position: relative; }");
    expect(css).toContain(".ws-card .ws-card-link.ws-icon-button { position: static; }");
    expect(css).toMatch(
      /\.ws-card-link\.ws-icon-button::after \{ content: ""; position: absolute; inset: 0;/,
    );
    // The controls inside stay above the link.
    expect(css).toMatch(
      /:is\(a:not\(\.ws-card-link\), button, [^)]*\[tabindex\]\) \{ position: relative; z-index: var\(--ws-layer-local-1\); \}/,
    );
    expect(css).toMatch(/\.ws-card:has\(\.ws-card-link\):hover \{ border-color:/);
  });

  it("DS-01@poc AC14: the card «Регулярні платежі» shows «—» when the month's payments are not known and a calm line when there are none", async () => {
    openBudget({
      "GET /v1/budget/periods/2026-11": {
        status: 200,
        body: period({ expectedPayments: null, summary: summary(null) }),
      },
    });
    await screen.findByRole("table");
    expect(plain(card("recurring").textContent)).toContain("—");
    cleanup();
    vi.useRealTimers();
    openBudget({
      "GET /v1/budget/periods/2026-11": {
        status: 200,
        body: period({
          expectedPayments: { categories: [], total: eur("0.00") },
          summary: summary(eur("0.00")),
        }),
      },
    });
    await screen.findByRole("table");
    await waitFor(() =>
      expect(plain(card("recurring").textContent)).toContain("Цього місяця регулярних платежів немає"),
    );
  });

  it("DS-01@poc AC15: «Дохід» with 8 sources shows 5 and the sixth row «Інші · 3» with its sum and share; the six rows add up to the total; focus on «Інші · 3» lists the three sources with their sums", async () => {
    openBudget();
    await screen.findByRole("table");
    const income = card("income");
    const rows = [...income.querySelectorAll<HTMLElement>(".bud-income-list > li")];
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 5).map((r) => plain(r.querySelector(".bud-name")?.textContent))).toEqual(
      SOURCES.slice(0, 5).map((s) => s.name),
    );
    const others = rows[5]!;
    expect(plain(others.textContent)).toContain("Інші · 3");
    // 25,00 + 13,40 + 0,05 = 38,45 €; 38,45 ÷ 6 372,75 = 0,6 % → «1 %».
    expect(plain(others.querySelector(".bud-income-sum")?.textContent)).toBe("38 €");
    expect(plain(others.querySelector(".bud-income-share")?.textContent)).toBe("1 %");
    // Every row has a sum and a share: 3 100,00 ÷ 6 372,75 = 48,6 % → «49 %»; 14,30 → «<1 %».
    expect(plain(rows[0]!.querySelector(".bud-income-share")?.textContent)).toBe("49 %");
    expect(plain(rows[4]!.querySelector(".bud-income-share")?.textContent)).toBe("<1 %");
    // «Отримано з <план>» is the exact sum of the six rows shown.
    const total = income.querySelector<HTMLElement>(".bud-income-total")!;
    expect(plain(total.textContent)).toContain("Отримано з 6 335 €");
    expect(plain(total.querySelector(".bud-income-sum")?.textContent)).toBe("6 373 €");
    const shown = rows.map((r) => plain(r.querySelector(".bud-income-sum")?.textContent));
    expect(shown).toEqual(["3 100 €", "2 500 €", "600 €", "120 €", "14 €", "38 €"]);
    // The tooltip of «Інші · 3» on keyboard focus: the three sources and their sums, nothing else.
    const button = within(others).getByRole("button", { name: "Інші · 3" });
    fireEvent.focus(button);
    const tip = plain((await screen.findByRole("tooltip")).textContent);
    expect(tip).toContain("Повернення за товар: 25 €");
    expect(tip).toContain("Продаж на OLX: 13 €");
    expect(tip).toContain("Відсотки на залишок: 0 €");
    expect(tip).not.toContain("Кешбек");
  });

  it("DS-01@poc FR 23: up to six sources are all rows of «Дохід», with no «Інші» and with the total", async () => {
    openBudget({
      "GET /v1/budget/periods/2026-11": {
        status: 200,
        body: period({
          incomeCategories: SOURCES.slice(0, 6).map((s) => ({
            categoryId: id(s.n),
            plan: eur(s.plan),
            actual: eur(s.actual),
            inBudgetCurrency: null,
          })),
        }),
      },
    });
    await screen.findByRole("table");
    const income = card("income");
    expect(income.querySelectorAll(".bud-income-list > li")).toHaveLength(6);
    expect(within(income).queryByRole("button", { name: /Інші/ })).toBeNull();
    expect(plain(income.querySelector(".bud-income-total .bud-income-sum")?.textContent)).toBe("6 359 €");
  });

  it("DS-01@poc FR 23: the tooltip of «Інші · N» lists up to 8 sources, then «…ще N»", async () => {
    // 15 sources: 5 rows, «Інші · 10»; the tooltip shows 8 of them and «…ще 2».
    const many = Array.from({ length: 15 }, (_, i) => ({
      categoryId: id(11 + (i % 8)),
      plan: eur("10.00"),
      actual: eur(`${100 - i}.00`),
      inBudgetCurrency: null,
    }));
    openBudget({
      "GET /v1/budget/periods/2026-11": { status: 200, body: period({ incomeCategories: many }) },
    });
    await screen.findByRole("table");
    fireEvent.focus(within(card("income")).getByRole("button", { name: "Інші · 10" }));
    const tip = plain((await screen.findByRole("tooltip")).textContent);
    expect(tip.split("; ")).toHaveLength(9);
    expect(tip).toMatch(/; …ще 2$/);
  });

  it("DS-01@poc FR 7: while the budget loads, «Дохід» and «Регулярні платежі» show a skeleton in the shape of their rows", async () => {
    openBudget({ "GET /v1/budget/periods/2026-11": () => new Promise<Reply>(() => {}) });
    await waitFor(() => expect(card("income").querySelector(".ws-skeleton")).not.toBeNull());
    expect(card("recurring").querySelector(".ws-skeleton")).not.toBeNull();
  });
});

describe("GRID-04@poc «Бюджет»: the column of cards in a future and a past month", () => {
  const stacked = () =>
    [...document.querySelectorAll("[data-plan-region='side'] > [data-plan-region]")].map((e) =>
      e.getAttribute("data-plan-region"),
    );
  const items = { from: "2026-12-01", to: "2026-12-31", items: [] };

  it("GRID-04@poc FR 1: a future month has «Дохід» and «Регулярні платежі» only, and no empty card", async () => {
    openBudget(
      {
        "GET /v1/budget/periods/2026-12": {
          status: 200,
          body: period({ period: "2026-12", mode: "future", incomeActual: null }),
        },
        "GET /v1/recurring/months/2026-12": { status: 200, body: { month: "2026-12", ...items } },
      },
      "#/planning/budget?period=2026-12",
    );
    await screen.findByRole("table");
    // «Можна витратити» is the current month's: its slot stays empty and is not drawn, so no empty card stands there.
    expect(stacked()).toEqual(["spendable", "income", "recurring"]);
    expect(card("spendable").getAttribute("data-empty")).toBe("true");
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "planning.css"), "utf8").replace(
      /\s+/g,
      " ",
    );
    expect(css).toContain(
      '.plan-grid[data-plan-page="budget"] .plan-stack > [data-empty] { display: none; }',
    );
    expect(card("categories").className).toContain("plan-span-8");
    // The banner of the plan spans the page, so the tops of the two columns stay on one line.
    expect(card("notes").className).toContain("plan-span-12");
    expect(card("notes").textContent).toContain("Це план на грудень");
    expect(card("categories").textContent).not.toContain("Це план на грудень");
  });

  it("GRID-04@poc FR 1: a past month keeps its summary on 12 and the categories on 12, with no column of cards", async () => {
    openBudget(
      {
        "GET /v1/budget/periods/2026-10": {
          status: 200,
          body: period({ period: "2026-10", mode: "past" }),
        },
      },
      "#/planning/budget?period=2026-10",
    );
    await screen.findByRole("table");
    expect(card("side")).toBeNull();
    expect(card("categories").className).toContain("plan-span-12");
  });
});

describe("DS-01@poc the budget wizard", () => {
  const wizard = {
    today: "2026-11-01",
    midPeriod: false,
    starts: [
      {
        start: "period-start",
        firstPeriod: "2026-11",
        from: "2026-11-01",
        to: "2026-11-30",
        days: null,
        daysInPeriod: null,
      },
    ],
    fromSpending: {
      available: true,
      historyMonths: 7,
      base: { from: "2026-08", to: "2026-10" },
      outdated: false,
      dataTo: "2026-10",
      periods: [{ from: "2026-08", to: "2026-10" }],
      unavailable: null,
      incomePlan: eur("5600.00"),
      incomeIrregular: false,
      categories: [{ categoryId: id(1), average: eur("405.00"), limit: eur("410.00") }],
      incomes: [{ categoryId: id(11), average: eur("5600.00"), plan: eur("5600.00"), irregular: false }],
    },
  };
  const allocation = {
    period: "2026-11",
    incomePlan: eur("5600.00"),
    limits: eur("410.00"),
    balance: {
      recurringOutsideLimits: eur("0.00"),
      unallocated: eur("5190.00"),
      debtMinimums: eur("0.00"),
      goalContributions: eur("0.00"),
      difference: eur("5190.00"),
      kind: "surplus",
      amount: eur("5190.00"),
    },
    choice: null,
    spendable: { period: "2026-11", amount: eur("2902.34"), missing: [] },
  };

  it("DS-01@poc AC21: the wizard opens from «Бюджет» as its own page, not a modal dialog; the «i» by «Можна витратити» shows only an explanation, with no buttons or fields", async () => {
    const api = fakeApi({
      "GET /v1/budget": { status: 200, body: { budget: null } },
      "GET /v1/budget/wizard": { status: 200, body: wizard },
      "GET /v1/categories": { status: 200, body: TREE },
      "GET /v1/space": {
        status: 200,
        body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
      },
      "POST /v1/budget/allocation": { status: 200, body: allocation },
      "GET /v1/goals": { status: 200, body: { goals: [] } },
      "GET /v1/debts": { status: 200, body: { debts: [] } },
      "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    });
    renderAt("#/planning/budget", api.client);
    const start = await screen.findByRole("link", { name: "Створити за моїми витратами" });
    expect(start.getAttribute("href")).toBe("#/planning/budget/new");
    window.location.hash = start.getAttribute("href")!;
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    // Its own page: the page heading and the steps, no dialog over «Бюджет».
    await methodStep();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[aria-modal='true']")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();

    // To the limits step, where «Можна витратити» is.
    fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
    await screen.findByRole("heading", { name: "Період бюджету" });
    fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    await screen.findByText(/Можна витратити в листопаді/);

    const info = screen.getByRole("button", { name: "Що таке «Можна витратити»" });
    expect(info.closest(".bud-wiz-spend")).not.toBeNull();
    fireEvent.focus(info);
    const tip = await screen.findByRole("tooltip");
    expect(plain(tip.textContent)).toBe(
      "Скільки лишиться на витрати до кінця місяця: дохід мінус уже витрачене, регулярні платежі, внески в цілі, заплановані витрати й обов’язкові категорії.",
    );
    expect(within(tip).queryAllByRole("button")).toHaveLength(0);
    expect(within(tip).queryAllByRole("textbox")).toHaveLength(0);
    expect(tip.querySelector("input, select, textarea, a, button")).toBeNull();
    // A hint, not a popover: clicking «i» opens no dialog either.
    fireEvent.click(info);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
