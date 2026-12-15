import { act, cleanup, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";

/**
 * Е-1 «Бюджет» of the redesign batch 2026-12-07 (board ScreenBudget.dc.html, rules 1–3 and the skeleton rule of
 * issue #1488): one 32 px heading row per card with the subtitle under it, cards of a row of one height, regular-case
 * card titles, and a skeleton that repeats the layout of the loaded page. Synthetic data, today is 2026-11-12.
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = (path: string) => readFileSync(join(here, path), "utf8");
const rule = (source: string, selector: string) =>
  source.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

const money = (amount: string) => ({ amount, currency: "EUR" });
const PAGE = "#/planning/budget";
const period = {
  period: "2026-11",
  mode: "current",
  currency: "EUR",
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
  groups: [],
  incomeActual: money("6000.00"),
  incomeCategories: [],
  incomePlan: money("6000.00"),
  outsidePlan: { categories: [], total: money("0.00") },
  plannedSavings: money("0.00"),
  proportional: null,
  totals: { limits: money("0.00"), spent: money("0.00"), remaining: money("0.00") },
};
const figures = {
  amount: money("1300.00"),
  daily: money("68.42"),
  overspend: null,
  income: {
    plan: money("6000.00"),
    actual: money("6000.00"),
    expected: money("6000.00"),
    stillExpected: money("0.00"),
    value: money("6000.00"),
    pending: false,
  },
  obligations: { items: [], total: money("0.00") },
  goals: { items: [], total: money("0.00") },
  plannedExpenses: { items: [], total: money("0.00") },
  mandatory: { categories: [], total: money("0.00") },
  mini: [{ row: "income", amount: money("6000.00") }],
};

function api(over: Record<string, Reply> = {}) {
  return fakeApi({
    "GET /v1/recurring/months/2026-11": {
      status: 200,
      body: { month: "2026-11", from: "2026-11-01", to: "2026-11-30", items: [] },
    },
    "GET /v1/budget": {
      status: 200,
      body: {
        budget: {
          id: "b0000000-0000-4000-8000-000000000001",
          createdOn: "2026-09-03",
          currency: "EUR",
          firstPeriod: "2026-09",
          incomePlan: money("6000.00"),
          limits: [],
          proportional: null,
          version: 1,
        },
      },
    },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/budget/periods/2026-11": { status: 200, body: period },
    "GET /v1/me/features": {
      status: 200,
      body: { features: ["budget.period", "budget.spendable", "budget.plan"] },
    },
    "GET /v1/budget/periods/2026-11/spendable": {
      status: 200,
      body: {
        period: "2026-11",
        currency: "EUR",
        daysLeft: 19,
        figures,
        unavailable: [],
        approximate: {
          nearestRateCount: 0,
          unavailableCount: 0,
          obligations: false,
          incomes: false,
          goals: false,
          plannedExpenses: false,
        },
      },
    },
    ...over,
  });
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Е-1 «Бюджет»: card heading row (DS-01@PoC FR 22, board rule 1, note 3)", () => {
  it("DS-01@PoC FR 22 (Е-1 note 3): «Можна витратити» has the title and the «›» in one 32 px row and the subtitle under the row", async () => {
    renderAt(PAGE, api().client);
    const title = await screen.findByRole("heading", { name: "Можна витратити" });
    const row = title.parentElement!;
    expect(row.className).toContain("bud-card-head");
    expect(within(row).getByRole("button", { name: "Показати розбивку суми" })).toBeTruthy();
    const sub = row.nextElementSibling as HTMLElement;
    expect(sub.textContent).toBe("до кінця листопада");
    expect(sub.contains(title)).toBe(false);
  });

  it("DS-01@PoC FR 22 (Е-1 note 3): the heading row is 32 px and centres its «›» without a negative margin", () => {
    const budget = css("budget/budget.css");
    const head = rule(budget, ".bud-card-head");
    expect(head).toMatch(/align-items:\s*center/);
    expect(head).toMatch(/min-block-size:\s*var\(--ws-space-6\)/);
    expect(rule(budget, ".bud-card-head > .ws-icon-button")).not.toMatch(/margin/);
    const spend = css("spendable/spendable.css");
    expect(rule(spend, ".bud-spend-head")).toMatch(/display:\s*grid/);
  });

  it("DS-01@PoC FR 22 (Е-1 rule 2, note 6): the titles of the cards of the last month are in regular case, and the cards of a row stretch to one height", () => {
    const per = css("period/period.css");
    expect(rule(per, ".per-title")).not.toMatch(/text-transform|letter-spacing/);
    expect(rule(per, ".per-head")).toMatch(/min-block-size:\s*var\(--ws-space-6\)/);
    expect(rule(per, ".per-columns")).toMatch(/align-items:\s*stretch/);
  });
});

describe("Е-1 «Бюджет»: skeleton in the layout of the page (DS-01@PoC FR 7, issue #1488 rule 4)", () => {
  it("DS-01@PoC FR 7 (Е-1 skeleton): while the month is read, the three cards of the top row and the table card show a skeleton with a heading row", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    renderAt(
      PAGE,
      api({
        "GET /v1/budget/periods/2026-11": (async () => (await gate, { status: 200, body: period })) as never,
      }).client,
    );
    const region = await screen.findByLabelText("Можна витратити");
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(region.querySelector(".bud-card-head")).not.toBeNull();
    for (const name of ["Дохід", "Регулярні платежі", "Категорії"]) {
      const card = screen.getByLabelText(name);
      expect(card.getAttribute("aria-busy"), name).toBe("true");
      expect(card.querySelector(".bud-card-head"), name).not.toBeNull();
    }
    await act(async () => release());
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Можна витратити" })).toBeTruthy();
  });
});

describe("Е-1 «Бюджет»: plan grid, limit cell and add row (board № 10, № 12, № 13)", () => {
  const plan = css("plan/plan.css");
  const budget = css("budget/budget.css");
  const ui = readFileSync(join(here, "../../../../packages/ui/src/styles/components.css"), "utf8");

  it("BUD-17@PoC FR 1 (Е-1 № 13, row geometry): the rows of the plan grid are 36 px, a number ends 10 px from the column edge, the header row has its own background and uppercase", () => {
    const cells = rule(plan, ".plan-table td");
    expect(cells).toContain("block-size: calc(var(--ws-space-1) * 9)");
    expect(cells).toContain("padding: calc(var(--ws-space-1) / 2)");
    expect(cells).toContain("padding-inline-end: calc(var(--ws-space-1) * 2.5)");
    const head = rule(plan, ".plan-table thead th");
    expect(head).toContain("background: var(--ws-surface-300)");
    expect(head).toContain("text-transform: uppercase");
    expect(rule(plan, ".plan-cell")).toContain("padding: 0 var(--ws-space-2)");
  });

  it("BUD-02@PoC FR 7 (Е-1 № 10): the limit field of a cell is 32 px, the place of ✓ and ✕ is kept in every row and the pencil shows on hover or focus", () => {
    expect(rule(ui, '.ws-field-box[data-size="cell"]')).toContain("block-size: var(--ws-space-6)");
    expect(rule(budget, ".bud-limit-slot")).toContain(
      "inline-size: calc(var(--ws-space-6) * 2 + var(--ws-space-1))",
    );
    expect(rule(budget, ".bud-limit-edit")).toContain("opacity: 0");
    expect(budget).toContain(".bud-table tr:focus-within .bud-limit-edit");
    expect(rule(budget, ".bud-limit-value")).toContain("text-decoration: underline dotted");
  });

  it("BUD-02@PoC FR 7 (Е-1 № 12): the add row is one 44 px row, its list is 32 px and the limit field stands right-aligned under «Ліміт»", () => {
    expect(rule(budget, ".bud-add-row td")).toContain("block-size: var(--ws-touch-target)");
    expect(rule(budget, ".bud-add-category .ws-select-control")).toContain("block-size: var(--ws-space-6)");
    expect(rule(budget, ".bud-add-limit .ws-field")).toContain("margin-inline-start: auto");
  });
});
