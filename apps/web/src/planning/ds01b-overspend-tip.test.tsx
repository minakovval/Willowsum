import { cleanup, screen } from "@testing-library/react";
import { Decimal } from "@willowsum/domain-kernel";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * DS-01@poc FR 25 (the AC17 example): on «Бюджет» the bar of an exceeded category has the tooltip and the accessible
 * name «✕ перевищено · −90,00 € (+900 %)» — the row's own overspend and its share of the limit. The second line under
 * the amount of «Залишок» (the rest of AC17) is not in this PR: see its body. Board PocPlanBudgetOverspent. Synthetic
 * categories and amounts; today is 2026-11-18 in Kyiv.
 */
const PAGE = "#/planning/budget";
const G_DAILY = "9a000000-0000-4000-8000-000000000002";
const money = (amount: string) => ({ amount, currency: "EUR" });
const idOf = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Cat {
  id: string;
  name: string;
  limit: string;
  spent: string;
  mandatory: boolean;
}
/** The AC17 example: the optional limits add up to 2 000,00 € (10 + 500 + 200 + 100 + 1 190 of «Інше»). */
const CATS: Cat[] = [
  { id: idOf(1), name: "Транспорт", limit: "10.00", spent: "100.00", mandatory: false },
  { id: idOf(2), name: "Кафе і ресторани", limit: "500.00", spent: "1000.00", mandatory: false },
  { id: idOf(3), name: "Подорожі", limit: "200.00", spent: "2600.00", mandatory: false },
  { id: idOf(4), name: "Оренда", limit: "900.00", spent: "900.00", mandatory: true },
  { id: idOf(5), name: "Одяг", limit: "100.00", spent: "30.00", mandatory: false },
  { id: idOf(6), name: "Інше", limit: "1190.00", spent: "0.00", mandatory: false },
];
const left = (c: Cat) => new Decimal(c.limit).minus(c.spent).toFixed(2);
const sum = (pick: (c: Cat) => string) => CATS.reduce((a, c) => a.plus(pick(c)), new Decimal(0)).toFixed(2);

const tree = {
  groups: [
    {
      id: G_DAILY,
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "neutral",
      categories: CATS.map((c) => ({
        id: c.id,
        groupId: G_DAILY,
        systemKey: null,
        kind: "expense",
        name: c.name,
        renamed: false,
        icon: "shopping",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: c.mandatory,
        hidden: false,
        deletable: true,
      })),
    },
  ],
};

const period = {
  period: "2026-11",
  mode: "current",
  currency: "EUR",
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
  groups: [
    {
      groupId: G_DAILY,
      categories: CATS.map((c) => ({
        categoryId: c.id,
        groupId: G_DAILY,
        limit: money(c.limit),
        mandatory: c.mandatory,
        spent: money(c.spent),
        remaining: money(left(c)),
      })),
    },
  ],
  incomeActual: money("5600.00"),
  incomeCategories: [],
  incomePlan: money("5600.00"),
  outsidePlan: { categories: [], total: money("0.00") },
  plannedSavings: money("0.00"),
  proportional: null,
  totals: {
    limits: money(sum((c) => c.limit)),
    spent: money(sum((c) => c.spent)),
    remaining: money(sum(left)),
  },
};

const BUDGET = {
  budget: {
    id: "b0000000-0000-4000-8000-000000000001",
    createdOn: "2026-09-03",
    currency: "EUR",
    firstPeriod: "2026-09",
    incomePlan: money("5600.00"),
    limits: [],
    proportional: null,
    version: 1,
  },
};

async function open() {
  const { client } = fakeApi({
    "GET /v1/budget": { status: 200, body: BUDGET },
    "GET /v1/categories": { status: 200, body: tree },
    "GET /v1/budget/periods/2026-11": { status: 200, body: period },
  });
  renderAt(PAGE, client);
  await screen.findByRole("table");
}

const rowOf = (name: string) => {
  const row = [...document.querySelectorAll<HTMLElement>(".bud-table tbody tr")].find(
    (r) => r.querySelector(".bud-name")?.firstChild?.textContent === name,
  );
  if (!row) throw new Error(`no row ${name}`);
  return row;
};
const usage = (name: string) => rowOf(name).querySelector<HTMLElement>(".ws-usage")!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DS-01@poc FR 25: the tooltip of an exceeded bar on «Бюджет»", () => {
  it("DS-01@poc FR 25: «Транспорт», «Кафе і ресторани», «Подорожі» — «✕ перевищено · −90,00 € (+900 %)», «−500,00 € (+100 %)», «−2 400,00 € (+1 200 %)» with levels 1, 4, 6", async () => {
    await open();
    const tip = (name: string) => plain(usage(name).getAttribute("title"));
    expect(tip("Транспорт")).toBe("✕ перевищено · −90 € (+900 %)");
    expect(tip("Кафе і ресторани")).toBe("✕ перевищено · −500 € (+100 %)");
    expect(tip("Подорожі")).toBe("✕ перевищено · −2 400 € (+1 200 %)");
    expect(usage("Транспорт").dataset["level"]).toBe("1");
    expect(usage("Кафе і ресторани").dataset["level"]).toBe("4");
    expect(usage("Подорожі").dataset["level"]).toBe("6");
  });

  it("DS-01@poc FR 25: the exceeded bar is spoken with the same text — an image named «✕ перевищено · −90,00 € (+900 %)»", async () => {
    await open();
    const bar = screen.getByRole("img", { name: /^✕ перевищено · −90\s€ \(\+900\s%\)$/ });
    expect(rowOf("Транспорт").contains(bar)).toBe(true);
    expect(bar.classList.contains("ws-usage-track")).toBe(true);
  });

  it("DS-01@poc FR 25: a row that is not exceeded has no overspend tooltip and its bar stays hidden from screen readers", async () => {
    await open();
    for (const name of ["Оренда", "Одяг"]) {
      expect(usage(name).hasAttribute("title")).toBe(false);
      expect(usage(name).querySelector(".ws-usage-track")!.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("DS-01@poc FR 25: the overspend amount is not repeated in the row's visible text — only in «Залишок»", async () => {
    await open();
    expect(plain(rowOf("Транспорт").textContent).match(/−90\s€/g)).toHaveLength(1);
  });
});
