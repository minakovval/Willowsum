import { cleanup, fireEvent, screen, within } from "@testing-library/react";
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
const sum = (cats: Cat[], pick: (c: Cat) => string) =>
  cats.reduce((a, c) => a.plus(pick(c)), new Decimal(0)).toFixed(2);

const tree = (cats: Cat[]) => ({
  groups: [
    {
      id: G_DAILY,
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "neutral",
      categories: cats.map((c) => ({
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
});

const period = (cats: Cat[]) => ({
  period: "2026-11",
  mode: "current",
  currency: "EUR",
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
  groups: [
    {
      groupId: G_DAILY,
      categories: cats.map((c) => ({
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
    limits: money(sum(cats, (c) => c.limit)),
    spent: money(sum(cats, (c) => c.spent)),
    remaining: money(sum(cats, left)),
  },
});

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

async function open(cats: Cat[] = CATS) {
  const { client } = fakeApi({
    "GET /v1/budget": { status: 200, body: BUDGET },
    "GET /v1/categories": { status: 200, body: tree(cats) },
    "GET /v1/budget/periods/2026-11": { status: 200, body: period(cats) },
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

describe("DS-01@poc AC37, BUD-02@poc AC34: sums and shares below one unit", () => {
  const cat = (n: number, name: string, limit: string, spent: string): Cat => {
    return { id: idOf(n), name, limit, spent, mandatory: false };
  };
  const SMALL = [
    cat(1, "Транспорт", "2000.00", "2000.40"),
    cat(2, "Одяг", "200.00", "0.40"),
    cat(3, "Інше", "50.00", "49.60"),
  ];
  const text = (selector: string, root: ParentNode = document) =>
    plain(root.querySelector(selector)!.textContent);
  const left = (name: string) => text("[data-col='remaining']", rowOf(name));
  const overSum = () => text(".bud-summary > div:nth-child(2) dd");

  it("DS-01@poc AC37: the tooltip «✕ перевищено · менше 1 € (менше 1 %)», the shares and «перевитрата менше 1 €»", async () => {
    await open(SMALL);
    expect(
      usage("Транспорт")
        .getAttribute("title")!
        .replace(/\u00a0/g, " "),
    ).toBe("✕ перевищено · менше 1 € (менше 1 %)");
    expect(text(".ws-usage-sub", rowOf("Транспорт"))).toBe("менше 1 % понад ліміт");
    expect(text(".ws-usage-sub", rowOf("Одяг"))).toBe("використано менше 1 % ліміту");
    expect(left("Транспорт")).toBe("перевитрата менше 1 €");
  });

  it("BUD-02@poc AC34: «Перевитрата менше 1 € у 1 категорії», a positive rest «менше 1 €», never «0 €»", async () => {
    await open(SMALL);
    expect(overSum()).toBe("менше 1 €");
    expect(text(".bud-summary")).toContain("у 1 категорії");
    expect(left("Інше")).toBe("менше 1 €");
  });

  it("BUD-02@poc AC34: «Разом» below zero by less than one unit says «перевитрата»", async () => {
    await open([cat(1, "Транспорт", "100.00", "100.40")]);
    expect(text("tfoot [data-col='remaining']")).toBe("перевитрата менше 1 €");
  });

  it("BUD-02@poc AC34: exactly one unit and zero read as whole units; a share below 1 % of a larger sum", async () => {
    await open([cat(1, "Транспорт", "1000.00", "1001.00"), cat(2, "Одяг", "200.00", "200.00")]);
    expect(left("Транспорт")).toBe("−1 €");
    expect(left("Одяг")).toBe("0 €");
    expect(overSum()).toBe("1 €");
    expect(
      usage("Транспорт")
        .getAttribute("title")!
        .replace(/\u00a0/g, " "),
    ).toBe("✕ перевищено · −1 € (менше 1 %)");
  });

  it("DS-01@poc AC37: the remainder counted while a limit is typed follows the same rule", async () => {
    await open([cat(1, "Транспорт", "100.00", "100.40")]);
    fireEvent.click(rowOf("Транспорт").querySelector(".bud-limit-value")!);
    const input = within(rowOf("Транспорт")).getByRole("textbox");
    expect(left("Транспорт")).toBe("перевитрата менше 1 €");
    fireEvent.change(input, { target: { value: "101" } });
    expect(left("Транспорт")).toBe("менше 1 €");
  });

  it("DS-01@poc FR 25: the share in the tooltip is rounded to the nearest percent", async () => {
    await open([cat(1, "Транспорт", "1000.00", "1016.00")]);
    expect(plain(usage("Транспорт").getAttribute("title"))).toBe("✕ перевищено · −16 € (+2 %)");
  });
});
