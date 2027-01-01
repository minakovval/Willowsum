import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { vi } from "vitest";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Reply } from "../../auth/testing.tsx";
import { CompareScreen } from "./ComparePage.tsx";
import { findLoadError } from "../../testing/findError.ts";

/**
 * BUD-06@poc b) (wave 2, row 132): S-132 «Порівняння» and S-290 «Рік: план і факт» with the period picker CMP-72@poc, on
 * `GET /v1/budget/compare` and `/year` (#605, #625). Only the screen is rendered (`CompareScreen`), on a fake API with
 * synthetic data; today is 2026-11-19 unless a test says otherwise. Boards: PocPlanCompare, …Base, …Period, …Year,
 * PocPlanCompareTexts.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const C = {
  cafe: "c0000000-0000-4000-8000-000000000001",
  travel: "c0000000-0000-4000-8000-000000000002",
  gifts: "c0000000-0000-4000-8000-000000000003",
  food: "c0000000-0000-4000-8000-000000000004",
  fuel: "c0000000-0000-4000-8000-000000000005",
  salary: "c0000000-0000-4000-8000-000000000006",
};
const G = { daily: "9a000000-0000-4000-8000-000000000001" };
const NAMES: Record<string, string> = {
  [C.cafe]: "Кафе і ресторани",
  [C.travel]: "Подорожі",
  [C.gifts]: "Подарунки",
  [C.food]: "Продукти",
  [C.fuel]: "Пальне",
  [C.salary]: "Дохід",
};

type Tone = "gain" | "gain-soft" | "loss" | "loss-soft" | "none";
const change = (amount: string, percent: string | null, tone: Tone) => ({
  amount: eur(amount),
  percent,
  direction: tone === "none" ? "none" : amount.startsWith("-") ? "down" : "up",
  tone,
});
const row = (
  categoryId: string | null,
  current: string,
  plan: string | null,
  planDifference: ReturnType<typeof change> | null,
  base: string | null,
  difference: ReturnType<typeof change> | null,
  tx = { current: 10, base: 8 as number | null },
) => ({
  categoryId,
  current: eur(current),
  plan: plan === null ? null : eur(plan),
  planDifference,
  base: base === null ? null : eur(base),
  difference,
  transactions: tx,
});

const OVERALL = row(
  null,
  "3144.46",
  "3000.00",
  change("144.46", "4.8", "loss"),
  "3071.10",
  change("73.36", "2.4", "loss-soft"),
);
const baseInfo = (base: string, extra: Record<string, unknown> = {}) => ({
  bases: ["previous", "last-year", "avg3", "avg6", "avg12"].map((b) => ({
    base: b,
    available: true,
    reason: null,
    months: b.startsWith("avg") ? Number(b.slice(3)) : null,
  })),
  base: {
    available: true,
    base,
    full: false,
    months: base.startsWith("avg") ? Number(base.slice(3)) : null,
    window: { from: "2026-07-01", to: "2026-09-30" },
  },
  ...extra,
});

function compare(base = "avg3", over: Record<string, unknown> = {}) {
  return {
    currency: "EUR",
    type: "month",
    window: { from: "2026-10-01", to: "2026-10-31" },
    countsFrom: null,
    inProgress: false,
    finished: true,
    year: "2026",
    finishedPeriods: 14,
    approximate: { nearestRateCount: 0, unavailableCount: 0 },
    ...baseInfo(base),
    income: {
      overall: row(
        null,
        "5550.00",
        "5500.00",
        change("50.00", "0.9", "gain-soft"),
        "5516.67",
        change("33.33", "0.6", "gain-soft"),
      ),
      categories: [
        row(
          C.salary,
          "5550.00",
          "5500.00",
          change("50.00", "0.9", "gain-soft"),
          "5516.67",
          change("33.33", "0.6", "gain-soft"),
        ),
      ],
    },
    expenses: {
      overall: OVERALL,
      categories: [
        row(C.travel, "0.00", null, null, "483.33", change("-483.33", "100.0", "gain"), {
          current: 0,
          base: 1,
        }),
        row(
          C.cafe,
          "498.60",
          "200.00",
          change("298.60", "149.3", "loss"),
          "258.60",
          change("240.00", "92.8", "loss"),
          { current: 26, base: 20 },
        ),
        row(
          C.food,
          "742.30",
          "750.00",
          change("-7.70", "1.0", "gain-soft"),
          "705.88",
          change("36.42", "5.2", "loss-soft"),
        ),
        row(
          C.fuel,
          "168.40",
          "170.00",
          change("-1.60", "0.9", "gain-soft"),
          "180.23",
          change("-11.83", "6.6", "gain-soft"),
        ),
      ],
    },
    largest: [
      { categoryId: C.travel, difference: eur("-483.33"), transactions: { current: 0, base: 1 } },
      { categoryId: C.cafe, difference: eur("240.00"), transactions: { current: 26, base: 20 } },
      { categoryId: C.food, difference: eur("36.42"), transactions: { current: 10, base: 10 } },
    ],
    ...over,
  };
}

const tree = {
  groups: [
    {
      id: G.daily,
      categories: Object.entries(NAMES).map(([id, name]) => ({ id, name })),
    },
  ],
};

function yearBody() {
  const months = Array.from({ length: 12 }, (_, i) => ({
    period: `2026-${String(i + 1).padStart(2, "0")}`,
    mode: i < 10 ? "past" : i === 10 ? "current" : "future",
  }));
  const cells = (fact: string, plan: string) =>
    months.map((m) =>
      m.mode === "future"
        ? { fact: null, plan: eur(plan), difference: null }
        : { fact: eur(fact), plan: eur(plan), difference: change("-12.00", "2.0", "gain-soft") },
    );
  const line = (fact: string, plan: string) => ({
    cells: cells(fact, plan),
    total: eur("5380.00"),
    plan: eur("5500.00"),
    difference: change("-120.00", "2.2", "gain-soft"),
  });
  return {
    currency: "EUR",
    year: "2026",
    months,
    approximate: { nearestRateCount: 0, unavailableCount: 0 },
    income: line("5380.00", "5500.00"),
    groups: [
      {
        groupId: G.daily,
        ...line("700.00", "720.00"),
        categories: [{ categoryId: C.food, ...line("700.00", "720.00") }],
      },
    ],
    expenses: line("700.00", "720.00"),
  };
}

const asked: URL[] = [];
function api(answer: (u: URL) => Reply | undefined = () => undefined, year: unknown = yearBody()) {
  asked.length = 0;
  return fakeApi({
    "GET /v1/budget/compare": ((_c: never, u: URL) => {
      asked.push(u);
      const type = u.searchParams.get("type") ?? "month";
      const base = u.searchParams.get("base") ?? (type === "year" || type === "ytd" ? "last-year" : "avg3");
      return answer(u) ?? { status: 200, body: compare(base, { type }) };
    }) as never,
    "GET /v1/budget/compare/year": ((_c: never, u: URL) => {
      asked.push(u);
      return { status: 200, body: year };
    }) as never,
    "GET /v1/categories": { status: 200, body: tree },
  });
}

function open(
  fake: ReturnType<typeof api>,
  hash = "#/planning/budget/compare?type=month&period=2026-10&base=avg3",
  today = "2026-11-19",
) {
  window.location.hash = hash;
  return render(
    <AuthApiProvider value={fake.client}>
      <CompareScreen today={today} />
    </AuthApiProvider>,
  );
}
/** The text a reader sees: the visually hidden spoken form is left out. */
const seen = (el: Element) => {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll(".ws-visually-hidden").forEach((n) => n.remove());
  return plain(copy.textContent);
};
const cells = (r: HTMLElement) => within(r).getAllByRole("cell").map(seen);
const tableOf = (name: string) => screen.getByRole("table", { name });
const rowOf = (table: HTMLElement, name: string) =>
  within(table).getByRole("row", { name: new RegExp(`^${name}`) });
const lastAsk = () => asked[asked.length - 1]!;
const heads = (table: HTMLElement) =>
  within(table)
    .getAllByRole("columnheader")
    .map((h) => plain(h.textContent));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  try {
    window.localStorage.clear();
  } catch {
    /* none */
  }
});
afterEach(cleanup);

describe("BUD-06@poc FR 1: the table of categories", () => {
  it("BUD-06@poc FR 1: the percent of a difference is a second line under the amount without « · »; the spoken form keeps both", async () => {
    open(api());
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    const cell = within(rowOf(expenses, "Кафе і ресторани")).getByText(/^▲ 299 €$/);
    expect(seen(cell.closest(".cmp-tone")!)).not.toContain("·");
    expect(plain(cell.querySelector(".cmp-percent")!.textContent)).toBe("149,3 %");
    const spoken = cell.closest(".cmp-tone")!.querySelector(".ws-visually-hidden")!.textContent;
    expect(plain(spoken)).toContain("149,3 %");
    const css = readFileSync(join(process.cwd(), "src/planning/compare/compare.css"), "utf8");
    expect(css).toMatch(/\.cmp-percent \{\s*display: block;/);
  });

  it("BUD-06@poc FR 1: the line under the tabs says the amounts are rounded to whole units", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    expect(plain(document.querySelector(".cmp-subtitle")!.textContent)).toMatch(
      /у валюті простору EUR · суми округлено до цілих$/,
    );
  });

  it("BUD-06@poc AC9: «План» of a category with a limit and «± до плану» in the strong red; a category without a limit has «–»", async () => {
    open(api());
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    const cafe = rowOf(expenses, "Кафе і ресторани");
    expect(cells(cafe)).toContain("200 €");
    const diff = within(cafe).getByText(/^▲ 299 €$/);
    expect(diff.closest(".cmp-tone")?.className).toContain("cmp-tone--loss");
    expect(diff.closest(".cmp-tone")?.className).not.toContain("soft");
    const travel = rowOf(expenses, "Подорожі");
    expect(cells(travel)[2]).toBe("–поза планом");
  });

  it("BUD-06@poc AC15: base «Сер. за 3 міс.» — soft red, strong red and soft green by the API's tone; one cell, no percent column", async () => {
    open(api());
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    const tone = (name: string, amount: RegExp, percent: string) => {
      const value = within(rowOf(expenses, name)).getByText(amount);
      expect(plain(value.querySelector(".cmp-percent")?.textContent)).toBe(percent);
      return value.closest(".cmp-tone")!.className;
    };
    expect(tone("Продукти", /^▲ 36 €$/, "5,2 %")).toContain("cmp-tone--loss-soft");
    expect(tone("Кафе і ресторани", /^▲ 240 €$/, "92,8 %")).toMatch(/cmp-tone--loss(?!-)/);
    expect(tone("Пальне", /^▼ 12 €$/, "6,6 %")).toContain("cmp-tone--gain-soft");
    const h = heads(expenses);
    expect(h).toContain("Сер. за 3 міс.");
    expect(h).toContain("± до сер.");
    expect(h).not.toContain("База");
    expect(h.some((x) => /^%$|відсот/i.test(x))).toBe(false);
  });

  it("BUD-06@poc FR 1: the differences are whole like the amounts beside them; below one unit «менше 1 €», never «0 €»; the percent is the API's, of the exact amounts", async () => {
    const body = compare("avg3", { inProgress: true, finished: false });
    body.expenses.categories = [
      row(
        C.food,
        "100.40",
        "101.00",
        change("-0.60", "0.6", "gain-soft"),
        "100.00",
        change("0.40", "1.4", "loss-soft"),
      ),
      row(
        C.fuel,
        "99.60",
        "99.00",
        change("0.60", "0.6", "loss-soft"),
        "100.00",
        change("-0.40", "0.4", "gain-soft"),
      ),
    ];
    body.largest = [{ categoryId: C.food, difference: eur("0.40"), transactions: { current: 1, base: 1 } }];
    open(api(() => ({ status: 200, body })));
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    // the plan is not reached yet: what is left of it is under one unit
    expect(cells(rowOf(expenses, "Продукти"))[3]).toBe("залишилось менше 1 €");
    expect(cells(rowOf(expenses, "Продукти"))[5]).toBe("▲ менше 1 €1,4 %");
    expect(cells(rowOf(expenses, "Пальне"))[3]).toBe("▲ менше 1 €0,6 %");
    const spoken = rowOf(expenses, "Продукти").querySelectorAll(".cmp-tone .ws-visually-hidden")[0]!;
    expect(plain(spoken.textContent)).toBe("зросло на менше 1 євро, 1,4 %");
    const card = screen.getByRole("region", { name: "Найбільші зміни" });
    expect(plain(within(card).getByRole("listitem").textContent)).toBe("Продукти: ▲ менше 1 € до середнього");
  });

  it("BUD-06@poc FR 1: the amounts are shown from the decimal strings — no float rounding, no re-sort", async () => {
    const big = "12345678901234567890.12";
    const body = compare("avg3");
    body.expenses.categories = [
      row(C.fuel, "9.50", null, null, null, null),
      row(C.food, big, null, null, null, null),
      row(C.cafe, "10.25", null, null, null, null),
    ];
    open(api(() => ({ status: 200, body })));
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    const names = within(expenses)
      .getAllByRole("row")
      .slice(1)
      .map((r) => plain(within(r).getAllByRole("cell")[0]!.textContent));
    expect(names.slice(0, 3)).toEqual(["Пальне", "Продукти", "Кафе і ресторани"]);
    expect(within(expenses).getByText("12 345 678 901 234 567 890 €")).toBeTruthy();
  });

  it("BUD-06@poc AC7: a category with a zero base shows the difference in euros without a percentage", async () => {
    const body = compare("avg3");
    body.expenses.categories = [
      row(
        C.gifts,
        "80.00",
        "100.00",
        change("-20.00", "20.0", "gain-soft"),
        "0.00",
        change("80.00", null, "loss"),
      ),
    ];
    open(api(() => ({ status: 200, body })));
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    expect(within(rowOf(expenses, "Подарунки")).getByText("▲ 80 €")).toBeTruthy();
  });

  it("BUD-06@poc AC12: the base columns are named by the chosen base; the control reads «Порівняти з:» and there is no «База»", async () => {
    open(api());
    const select = (await screen.findByLabelText("Порівняти з:")) as HTMLSelectElement;
    expect(select.value).toBe("avg3");
    fireEvent.change(select, { target: { value: "previous" } });
    await waitFor(() => expect(lastAsk().searchParams.get("base")).toBe("previous"));
    const expenses = await screen.findByRole("table", { name: "Витрати" });
    await waitFor(() => expect(heads(expenses)).toContain("Попер. період"));
    expect(heads(expenses)).toContain("± до попер.");
    expect(heads(expenses)).not.toContain("База");
  });

  it("BUD-06@poc AC13: «Попередній період», «Той самий період минулого року» and «Середнє за 12 міс.» name the columns", async () => {
    open(api());
    const select = (await screen.findByLabelText("Порівняти з:")) as HTMLSelectElement;
    const expected: [string, string, string][] = [
      ["previous", "Попер. період", "± до попер."],
      ["last-year", "Минулий рік", "± до мин. року"],
      ["avg12", "Сер. за 12 міс.", "± до сер."],
    ];
    for (const [value, base, diff] of expected) {
      fireEvent.change(select, { target: { value } });
      await waitFor(() => expect(heads(tableOf("Витрати"))).toContain(base));
      expect(heads(tableOf("Витрати"))).toContain(diff);
    }
  });

  it.each([
    [
      "month&period=2026-10",
      "Попередній період (вересень 2026)",
      "Той самий період минулого року (жовтень 2025)",
    ],
    [
      "quarter&period=2026-Q4",
      "Попередній період (III квартал 2026)",
      "Той самий період минулого року (IV квартал 2025)",
    ],
  ])(
    "BUD-06@poc FR 1: the base list names the period of the two period bases — %s",
    async (q, prev, last) => {
      open(api(), `#/planning/budget/compare?type=${q}&base=avg3`);
      const select = (await screen.findByLabelText("Порівняти з:")) as HTMLSelectElement;
      const names = Object.fromEntries([...select.options].map((o) => [o.value, o.textContent]));
      expect(names["previous"]).toBe(prev);
      expect(names["last-year"]).toBe(last);
      expect(plain(names["avg3"])).toBe("Середнє за 3 міс.");
    },
  );

  it("BUD-06@poc AC2: the three largest changes are explained as facts — «Кафе і ресторани: ▲ 240 € до середнього, на 6 транзакцій більше»", async () => {
    open(api());
    const card = await screen.findByRole("region", { name: "Найбільші зміни" });
    const items = within(card)
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(items).toEqual([
      "Подорожі: ▼ 483 € до середнього, на 1 транзакцію менше",
      "Кафе і ресторани: ▲ 240 € до середнього, на 6 транзакцій більше",
      "Продукти: ▲ 36 € до середнього",
    ]);
  });
});

describe("BUD-06@poc FR 1: the columns of «Порівняння» on a wide screen", () => {
  afterEach(() => vi.restoreAllMocks());

  it("BUD-06@poc FR 1: an amount wider than its column does not turn the income and expenses tables into cards", async () => {
    // jsdom has no layout: every amount cell needs more than it has, the case that asks `Table` for cards.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(120);
    open(api(), "#/planning/budget/compare?type=ytd&period=2026");
    for (const name of ["Доходи", "Витрати"]) {
      const table = await screen.findByRole("table", { name });
      expect(table.closest(".ws-dtable-frame")!.getAttribute("data-cards")).not.toBe("true");
      // Its own box scrolls when the columns are wider, and the keyboard reaches it.
      expect(screen.getByRole("region", { name }).contains(table)).toBe(true);
      expect(screen.getByRole("region", { name }).getAttribute("tabindex")).toBe("0");
    }
  });
});

describe("BUD-06@poc: the base, the window and the approximate counts", () => {
  it("BUD-06@poc AC1: a period in progress compares the same dates; «Повний попередній період» asks for the base whole", async () => {
    const cut = compare("previous", {
      inProgress: true,
      finished: false,
      window: { from: "2026-11-01", to: "2026-11-12" },
      base: {
        available: true,
        base: "previous",
        full: false,
        months: null,
        window: { from: "2026-10-01", to: "2026-10-12" },
      },
    });
    const fake = api((u) => ({
      status: 200,
      body:
        u.searchParams.get("full") === "true"
          ? { ...cut, base: { ...cut.base, full: true, window: { from: "2026-10-01", to: "2026-10-31" } } }
          : cut,
    }));
    open(fake, "#/planning/budget/compare?type=month&period=2026-11&base=previous", "2026-11-12");
    expect(await screen.findByText(/1–12 лист\. 2026 · база на ту саму дату: 1–12 жовт\. 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Повний попередній період" }));
    await waitFor(() => expect(lastAsk().searchParams.get("full")).toBe("true"));
    expect(await screen.findByText(/база цілком: 1–31 жовт\. 2026/)).toBeTruthy();
  });

  it("BUD-06@poc AC6: the base on 31 March ends on the last day of the shorter month, as the API gives it", async () => {
    const body = compare("previous", {
      inProgress: true,
      window: { from: "2026-03-01", to: "2026-03-31" },
      base: {
        available: true,
        base: "previous",
        full: false,
        months: null,
        window: { from: "2026-02-01", to: "2026-02-28" },
      },
    });
    open(
      api(() => ({ status: 200, body })),
      "#/planning/budget/compare?type=month&period=2026-03&base=previous",
      "2026-03-31",
    );
    expect(await screen.findByText(/база на ту саму дату: 1–28 лют\. 2026/)).toBeTruthy();
  });

  it("BUD-06@poc AC5: no data a year ago — «Той самий період минулого року» is inactive with the reason and a link to import; the average says «за 2 міс.»", async () => {
    const body = compare("avg6", {
      bases: [
        { base: "previous", available: true, reason: null, months: null },
        { base: "last-year", available: false, reason: "no_history", months: null },
        { base: "avg3", available: true, reason: null, months: 2 },
        { base: "avg6", available: true, reason: null, months: 2 },
        { base: "avg12", available: true, reason: null, months: 2 },
      ],
      base: {
        available: true,
        base: "avg6",
        full: false,
        months: 2,
        window: { from: "2026-09-01", to: "2026-10-31" },
      },
    });
    open(
      api(() => ({ status: 200, body })),
      "#/planning/budget/compare?type=month&period=2026-11&base=avg6",
    );
    const option = (await screen.findByRole("option", {
      name: /^Той самий період минулого року — немає даних за листопад 2025$/,
    })) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Імпортувати старі виписки" })).toBeTruthy();
    expect(await screen.findByText("за 2 міс.")).toBeTruthy();
  });

  it("BUD-06@poc EC «База недоступна»: the table keeps the plan, the base columns show «–» and a note says why", async () => {
    const body = {
      ...compare("last-year"),
      base: { available: false, base: "last-year", full: false, months: null, window: null },
    };
    body.expenses.categories = [
      row(C.cafe, "498.60", "200.00", change("298.60", "149.3", "loss"), null, null),
    ];
    body.largest = [];
    open(
      api(() => ({ status: 200, body })),
      "#/planning/budget/compare?type=month&period=2026-10&base=last-year",
    );
    expect(
      await screen.findByText("Базу порівняння не можна показати: за її дати немає даних."),
    ).toBeTruthy();
    const cafe = rowOf(tableOf("Витрати"), "Кафе і ресторани");
    expect(cells(cafe)).toEqual(["Кафе і ресторани", "499 €", "200 €", "▲ 299 €149,3 %", "–", "–"]);
    expect(screen.queryByRole("region", { name: "Найбільші зміни" })).toBeNull();
  });

  it("BUD-06@poc FR 1: the approximate notice shows its counts — the nearest rate and the missing rate", async () => {
    const body = compare("avg3", { approximate: { nearestRateCount: 3, unavailableCount: 2 } });
    open(api(() => ({ status: 200, body })));
    expect(await screen.findByText(/3 транзакції за найближчим курсом/)).toBeTruthy();
    expect(screen.getByText("Курс недоступний · 2")).toBeTruthy();
  });
});

describe("BUD-06@poc: «З початку року» of a past year (owner, 2026-11-19)", () => {
  const past = compare("last-year", {
    type: "ytd",
    finishedPeriods: 30,
    inProgress: false,
    finished: false,
    year: "2025",
    window: { from: "2025-01-01", to: "2025-11-19" },
    base: {
      available: true,
      base: "last-year",
      full: false,
      months: null,
      window: { from: "2024-01-01", to: "2024-11-19" },
    },
  });
  it("CMP-72@poc FR 2: «‹» works for «З початку року» and goes to the year before; «Повний попередній період» is offered although `inProgress` is false", async () => {
    const fake = api((u) => ({
      status: 200,
      body: { ...past, base: { ...past.base, full: u.searchParams.get("full") === "true" } },
    }));
    open(fake, "#/planning/budget/compare?type=ytd&period=2025");
    expect(
      await screen.findByText(/1 січ\. – 19 лист\. 2025 · база на ту саму дату: 1 січ\. – 19 лист\. 2024/),
    ).toBeTruthy();
    const full = screen.getByRole("switch", { name: "Повний попередній період" });
    fireEvent.click(full);
    await waitFor(() => expect(lastAsk().searchParams.get("full")).toBe("true"));
    expect(lastAsk().searchParams.get("type")).toBe("ytd");
    const prev = screen.getByRole("button", { name: "Попередній період" });
    expect(prev.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(prev);
    await waitFor(() => expect(lastAsk().searchParams.get("period")).toBe("2024"));
  });

  it("CMP-72@poc FR 2: «‹» of «З початку року» is inactive, with «Даних раніше немає», when the history starts in that year", async () => {
    const fake = api(() => ({ status: 200, body: { ...past, finishedPeriods: 13 } }));
    open(fake, "#/planning/budget/compare?type=ytd&period=2025");
    await screen.findByRole("table", { name: "Витрати" });
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /^Попередній період\. Даних раніше немає$/ })
          .getAttribute("aria-disabled"),
      ).toBe("true"),
    );
  });
});

describe("BUD-06@poc AC1: the default period", () => {
  it("BUD-06@poc AC1: opened without a choice on the 12th, the screen shows the month in progress, the same dates, and offers «Повний попередній період»", async () => {
    const cut = compare("previous", {
      inProgress: true,
      finished: false,
      window: { from: "2026-11-01", to: "2026-11-12" },
      base: {
        available: true,
        base: "previous",
        full: false,
        months: null,
        window: { from: "2026-10-01", to: "2026-10-12" },
      },
    });
    const fake = api(() => ({ status: 200, body: cut }));
    open(fake, "#/planning/budget/compare", "2026-11-12");
    expect(await screen.findByRole("button", { name: "Листопад 2026" })).toBeTruthy();
    expect(lastAsk().searchParams.get("period")).toBe("2026-11");
    expect(await screen.findByRole("switch", { name: "Повний попередній період" })).toBeTruthy();
    expect(await screen.findByText(/база на ту саму дату/)).toBeTruthy();
  });
});

const openPicker = () => fireEvent.click(document.querySelector<HTMLElement>(".ws-period-button")!);
const chooseType = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
/** A pointer press on a type: the click has a `detail`, an arrow key's has none. */
const pressType = (name: string) => fireEvent.click(screen.getByRole("radio", { name }), { detail: 1 });
const option = (name: string) =>
  within(screen.getByRole("listbox", { name: "Період" })).getByRole("option", { name });

describe("CMP-72@poc: the lists and «‹»", () => {
  it("CMP-72@poc FR 1: the popover opens on the chosen period; the arrows move over the grid, inactive cells are skipped", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    openPicker();
    const chosen = option("Жовтень 2026");
    expect(chosen.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(chosen);
    const grid = screen.getByRole("listbox", { name: "Період" });
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(option("Вересень 2026"));
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    expect(document.activeElement).toBe(option("Червень 2026"));
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(document.activeElement).toBe(option("Вересень 2026"));
    // A month of the future is not reached: the focus stays.
    fireEvent.keyDown(grid, { key: "End" });
    expect(document.activeElement).toBe(option("Листопад 2026"));
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(document.activeElement).toBe(option("Листопад 2026"));
    fireEvent.keyDown(grid, { key: "Home" });
    expect(document.activeElement).toBe(option("Січень 2026"));
  });

  it("CMP-72@poc FR 2: «‹» of «З початку року» is inactive when the history starts after the end of the earlier window (history from December 2025, today November 2026)", async () => {
    open(
      api((u) => ({
        status: 200,
        body: compare("last-year", { type: u.searchParams.get("type") ?? "ytd", finishedPeriods: 11 }),
      })),
      "#/planning/budget/compare?type=ytd&period=2026",
    );
    await screen.findByRole("table", { name: "Витрати" });
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /^Попередній період\. Даних раніше немає$/ })
          .getAttribute("aria-disabled"),
      ).toBe("true"),
    );
  });

  it("CMP-72@poc FR 1: the reason of an inactive base keeps «IV квартал» in capitals", async () => {
    const body = compare("previous", {
      type: "quarter",
      bases: [
        { base: "previous", available: true, reason: null, months: null },
        { base: "last-year", available: false, reason: "no_history", months: null },
        { base: "avg3", available: true, reason: null, months: 3 },
        { base: "avg6", available: true, reason: null, months: 3 },
        { base: "avg12", available: true, reason: null, months: 3 },
      ],
    });
    open(
      api(() => ({ status: 200, body })),
      "#/planning/budget/compare?type=quarter&period=2026-Q4&base=previous",
    );
    expect(
      await screen.findByRole("option", {
        name: /^Той самий період минулого року — немає даних за IV квартал 2025$/,
      }),
    ).toBeTruthy();
  });
});

describe("CMP-72@poc: the period picker", () => {
  it("CMP-72@poc AC1: the type «Квартал» turns «Жовтень 2026» into «IV квартал 2026» and the table is built for the quarter", async () => {
    const fake = api();
    open(fake);
    await screen.findByRole("table", { name: "Витрати" });
    const before = fake.calls.length;
    openPicker();
    chooseType("Квартал");
    // The popover stays open and the page is not rebuilt until a period is chosen.
    expect(screen.getByRole("dialog", { name: "Період" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Жовтень 2026" })).toBeTruthy();
    expect(fake.calls.length).toBe(before);
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(4);
    expect(option("IV квартал 2026").getAttribute("tabindex")).toBe("0");
    fireEvent.click(option("IV квартал 2026"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("button", { name: "IV квартал 2026" })).toBeTruthy();
    await waitFor(() => expect(lastAsk().searchParams.get("type")).toBe("quarter"));
    expect(lastAsk().searchParams.get("period")).toBe("2026-Q4");
  });

  it("CMP-72@poc AC2: type «Рік», «‹» shows 2025 and the base is «Минулий рік»", async () => {
    open(api(), "#/planning/budget/compare?type=year&period=2026");
    await screen.findByRole("table", { name: "Витрати" });
    fireEvent.click(screen.getByRole("button", { name: "Попередній період" }));
    expect(await screen.findByRole("button", { name: "2025" })).toBeTruthy();
    await waitFor(() => expect(lastAsk().searchParams.get("period")).toBe("2025"));
    const select = (await screen.findByLabelText("Порівняти з:")) as HTMLSelectElement;
    expect(select.value).toBe("last-year");
    expect(within(select).getByRole("option", { name: "Минулий рік" })).toBeTruthy();
  });

  it("CMP-72@poc AC3: «›» is inactive for the current month", async () => {
    open(api(), "#/planning/budget/compare?type=month&period=2026-11&base=previous");
    await screen.findByRole("table", { name: "Витрати" });
    expect(screen.getByRole("button", { name: "Наступний період" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("CMP-72@poc AC4: the popover offers «Місяць», «Квартал», «З початку року», «Рік», no «Власний»; there is no separate field of the type", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    expect(screen.queryByRole("button", { name: /Тип періоду/ })).toBeNull();
    const opener = screen.getByRole("button", { name: "Жовтень 2026" });
    expect(opener.getAttribute("aria-haspopup")).toBe("dialog");
    openPicker();
    const types = within(screen.getByRole("radiogroup", { name: "Тип періоду" })).getAllByRole("radio");
    expect(types.map((r) => r.closest("label")!.textContent)).toEqual([
      "Місяць",
      "Квартал",
      "З початку року",
      "Рік",
    ]);
  });

  it("CMP-72@poc AC10: the months are a year of 12 cells with «‹ ›»; a month without data or in the future is inactive", async () => {
    open(api(), "#/planning/budget/compare?type=month&period=2026-10&base=previous");
    await screen.findByRole("table", { name: "Витрати" });
    openPicker();
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(12);
    expect(option("Грудень 2026").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(option("Грудень 2026"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Наступний рік" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Попередній рік" }));
    expect(option("Грудень 2025").getAttribute("aria-disabled")).toBeNull();
    // The history begins later than January 2025: the month has no data and a press does nothing.
    expect(option("Січень 2025").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(option("Січень 2025"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(option("Грудень 2025"));
    await waitFor(() => expect(lastAsk().searchParams.get("period")).toBe("2025-12"));
  });

  it("CMP-72@poc AC11: a press on «З початку року» applies the current year to date at once and closes the popover; there is no list of years", async () => {
    open(api(), "#/planning/budget/compare?type=month&period=2026-10&base=previous");
    await screen.findByRole("table", { name: "Витрати" });
    openPicker();
    pressType("З початку року");
    await waitFor(() => expect(lastAsk().searchParams.get("type")).toBe("ytd"));
    expect(lastAsk().searchParams.get("period")).toBe("2026");
    expect(screen.queryByRole("dialog")).toBeNull();
    const field = await screen.findByRole("button", { name: "1 січ. – 19 лист. 2026" });
    expect(document.activeElement).toBe(field);
  });

  it("CMP-72@poc AC11: arrows that land on «З початку року» show its dates and change nothing; Enter or Space applies it", async () => {
    for (const key of ["Enter", " "]) {
      open(api(), "#/planning/budget/compare?type=month&period=2026-10&base=previous");
      await screen.findByRole("table", { name: "Витрати" });
      openPicker();
      chooseType("З початку року");
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Попередній рік" })).toBeNull();
      expect(
        within(screen.getByRole("dialog")).getByRole("button", { name: "1 січ. – 19 лист. 2026" }),
      ).toBeTruthy();
      expect(window.location.hash).toContain("type=month");
      fireEvent.keyDown(screen.getByRole("radio", { name: "З початку року" }), { key });
      await waitFor(() => expect(window.location.hash).toContain("type=ytd"));
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("CMP-72@poc AC11: on a past year to date a press on the type returns to the current one", async () => {
    open(api(), "#/planning/budget/compare?type=ytd&period=2025");
    expect(await screen.findByRole("button", { name: "1 січ. – 19 лист. 2025" })).toBeTruthy();
    openPicker();
    pressType("З початку року");
    await waitFor(() => expect(lastAsk().searchParams.get("period")).toBe("2026"));
  });

  it("CMP-72@poc AC11: today 29 February — the year before ends on 28 February", async () => {
    open(api(), "#/planning/budget/compare?type=ytd&period=2027", "2028-02-29");
    expect(await screen.findByRole("button", { name: "1 січ. – 28 лют. 2027" })).toBeTruthy();
  });

  it("CMP-72@poc AC6: a change by an arrow is announced politely — «Показано: Вересень 2026»", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    fireEvent.click(screen.getByRole("button", { name: "Попередній період" }));
    await waitFor(() =>
      expect(screen.getByText("Показано: Вересень 2026").getAttribute("role")).toBe("status"),
    );
  });

  it("CMP-72@poc FR 1: the keyboard opens the popover, Esc closes it and the focus returns to the opener", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    const opener = screen.getByRole("button", { name: "Жовтень 2026" });
    opener.focus();
    fireEvent.keyDown(opener, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Період" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("BUD-06@poc FR 2: the budget's first period from the middle of a month", () => {
  const first = (full: boolean, base = "previous") =>
    api(() => ({
      status: 200,
      body: compare(base, {
        countsFrom: "2026-10-18",
        window: { from: "2026-10-18", to: "2026-10-31" },
        base: {
          ...baseInfo(base).base,
          full,
          window: { from: full ? "2026-09-01" : "2026-09-18", to: "2026-09-30" },
        },
      }),
    }));
  const notes = () => [...document.querySelectorAll(".cmp-note")].map((n) => plain(n.textContent));

  it("BUD-06@poc FR 2: the page says from which day the month and its base count, and offers «Повний попередній період»", async () => {
    open(first(false), "#/planning/budget/compare?type=month&period=2026-10&base=previous");
    await screen.findByRole("table", { name: "Витрати" });
    expect(notes()).toContain(
      "Бюджет почався 18 жовт. 2026 р.: раніші дні того місяця не враховано, у базі — ті самі дні.",
    );
    expect(notes().some((n) => n.includes("база на ту саму дату: 18–30 вер. 2026"))).toBe(true);
    fireEvent.click(screen.getByRole("switch", { name: "Повний попередній період" }));
    await waitFor(() => expect(lastAsk().searchParams.get("full")).toBe("true"));
  });

  it("BUD-06@poc FR 2: with the whole base the note names only the month's own days; an average counts the same days", async () => {
    const page = open(
      first(true),
      "#/planning/budget/compare?type=month&period=2026-10&base=previous&full=true",
    );
    await screen.findByRole("table", { name: "Витрати" });
    expect(notes()).toContain("Бюджет почався 18 жовт. 2026 р.: раніші дні того місяця не враховано.");
    page.unmount();
    open(first(false, "avg3"));
    await screen.findByRole("table", { name: "Витрати" });
    expect(notes()).toContain(
      "Бюджет почався 18 жовт. 2026 р.: раніші дні того місяця не враховано, у базі — ті самі дні.",
    );
    expect(screen.queryByRole("switch", { name: "Повний попередній період" })).toBeNull();
    expect(notes().some((n) => n.includes("база на ту саму дату"))).toBe(false);
  });

  it("BUD-06@poc FR 2: when the only income came before the budget's first day, «Доходи» shows its empty state", async () => {
    const data = compare("previous", { countsFrom: "2026-10-18" });
    open(
      api(() => ({ status: 200, body: { ...data, income: { ...data.income, categories: [] } } })),
      "#/planning/budget/compare?type=month&period=2026-10&base=previous",
    );
    await screen.findByRole("table", { name: "Витрати" });
    expect(screen.getByText("Записів немає")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Доходи" })).toBeNull();
  });
});

describe("BUD-06@poc FR 11: S-290 «Рік: план і факт»", () => {
  it("BUD-06@poc FR 11: the switch stands above the row of the filters; the row holds the period and «Порівняти з:»", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    const row = document.querySelector<HTMLElement>(".cmp-toolbar")!;
    const view = screen.getByRole("radiogroup", { name: /.+/ });
    expect(row.contains(view)).toBe(false);
    expect(view.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(row).getByLabelText("Порівняти з:")).toBeTruthy();
  });

  it("BUD-06@poc AC11: 12 months of 2026, December only the plan in grey, «Разом за рік», «План», «Різниця» and «Дохід» on top", async () => {
    open(api(), "#/planning/budget/compare?type=year&period=2026&view=year");
    const table = await screen.findByRole("table", { name: "2026 · план і факт за місяцями" });
    const h = heads(table);
    expect(h).toHaveLength(1 + 12 + 3);
    expect(h.slice(-3)).toEqual(["Разом за рік", "План", "Різниця"]);
    const rows = within(table).getAllByRole("row");
    expect(plain(within(rows[1]!).getAllByRole("cell")[0]!.textContent)).toBe("Дохід");
    const december = plain(within(rows[1]!).getAllByRole("cell")[12]!.textContent);
    expect(december).toBe("5 500план");
    expect(within(rows[1]!).getAllByRole("cell")[12]!.querySelector(".ws-muted")).not.toBeNull();
    expect(lastAsk().pathname).toBe("/v1/budget/compare/year");
    expect(lastAsk().searchParams.get("year")).toBe("2026");
  });

  it("BUD-06@poc FR 11: a past month without data shows «–», never «0» nor a grey plan; a month with data and no spending keeps «0»", async () => {
    const body = yearBody();
    const line = body.groups[0]!.categories[0]!;
    const month = (i: number, fact: string | null) => {
      line.cells[i] = {
        fact: fact === null ? null : eur(fact),
        plan: fact === null ? eur("720.00") : null,
        difference: null,
      } as never;
    };
    month(0, null);
    month(1, "0.00");
    open(api(undefined, body), "#/planning/budget/compare?type=year&period=2026&view=year");
    const table = await screen.findByRole("table", { name: /план і факт/ });
    const food = cells(rowOf(table, NAMES[C.food]!));
    expect(food[1]).toBe("––");
    expect(food[2]).toBe("0–");
    // December has not come: its plan, grey.
    expect(food[12]).toBe("720план");
  });

  it("BUD-06@poc AC14: «Рік: план і факт» of «III квартал 2026» shows the 12 months of 2026", async () => {
    open(api(), "#/planning/budget/compare?type=quarter&period=2026-Q3");
    await screen.findByRole("table", { name: "Витрати" });
    fireEvent.click(screen.getByRole("radio", { name: "Рік: план і факт" }));
    const table = await screen.findByRole("table", { name: "2026 · план і факт за місяцями" });
    expect(heads(table)).toHaveLength(16);
    expect(lastAsk().searchParams.get("year")).toBe("2026");
  });

  it("BUD-06@poc AC12: the switch «З порівнянням / Рік: план і факт» stays visible after the type changes to «Квартал» and «Рік»", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    for (const [type, period] of [
      ["Квартал", "IV квартал 2026"],
      ["Рік", "2026"],
    ] as const) {
      openPicker();
      chooseType(type);
      fireEvent.click(option(period));
      await waitFor(() => expect(screen.getByRole("button", { name: period })).toBeTruthy());
      expect(screen.getByRole("radio", { name: "З порівнянням" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Рік: план і факт" })).toBeTruthy();
    }
  });
});

describe("BUD-06@poc FR 1: «З початку року»", () => {
  it("BUD-06@poc AC10: the type «З початку року» gives «1 січ. – 20 жовт. 2026» and the base «Той самий період минулого року»", async () => {
    open(api(), "#/planning/budget/compare?type=month&period=2026-10&base=avg3", "2026-10-20");
    await screen.findByRole("table", { name: "Витрати" });
    openPicker();
    pressType("З початку року");
    expect(await screen.findByRole("button", { name: "1 січ. – 20 жовт. 2026" })).toBeTruthy();
    await waitFor(() => expect(lastAsk().searchParams.get("type")).toBe("ytd"));
    expect(lastAsk().searchParams.get("period")).toBe("2026");
    expect(((await screen.findByLabelText("Порівняти з:")) as HTMLSelectElement).value).toBe("last-year");
  });
});

describe("BUD-06@poc «Стани інтерфейсу»", () => {
  it("BUD-06@poc EC loading: the skeleton of the table is shown while the answer is awaited", async () => {
    let release: (r: Reply) => void = () => undefined;
    const wait = new Promise<Reply>((r) => (release = r));
    const fake = fakeApi({
      "GET /v1/budget/compare": (() => wait) as never,
      "GET /v1/categories": { status: 200, body: tree },
    });
    open(fake);
    expect((await screen.findAllByRole("status")).length).toBeGreaterThan(0);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    release({ status: 200, body: compare() });
    expect(await screen.findByRole("table", { name: "Витрати" })).toBeTruthy();
  });

  it("BUD-06@poc EC empty: without a finished period — «Ще немає завершених періодів для порівняння» with a link to import", async () => {
    open(api(() => ({ status: 200, body: compare("avg3", { finishedPeriods: 0 }) })));
    expect(
      await screen.findByRole("heading", { name: "Ще немає завершених періодів для порівняння" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Імпортувати старі виписки" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("BUD-06@poc EC error: «Не вдалося побудувати порівняння» with «Спробувати ще раз» that asks again", async () => {
    let fail = true;
    open(api(() => (fail ? problem(500, "INTERNAL") : { status: 200, body: compare() })));
    expect((await findLoadError()).textContent).toContain("Не вдалося побудувати порівняння");
    expect(screen.getByText(/^Код: /)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByRole("table", { name: "Витрати" })).toBeTruthy();
    // The picker stays usable in the error state.
    openPicker();
    expect(screen.getByRole("dialog", { name: "Період" })).toBeTruthy();
  });

  it("BUD-06@poc EC error: a function that is off (404) is said plainly, not as a broken table", async () => {
    open(api(() => problem(404, "NOT_FOUND")));
    expect((await findLoadError()).textContent).toContain("Не вдалося побудувати порівняння");
  });
});

describe("BUD-06@poc FR 12: a period that has not ended", () => {
  const running = (base = "previous", full = false) =>
    compare(base, {
      inProgress: true,
      finished: false,
      window: { from: "2026-11-01", to: "2026-11-12" },
      base: {
        available: true,
        base,
        full,
        months: base.startsWith("avg") ? 3 : null,
        window: { from: "2026-10-01", to: full ? "2026-10-31" : "2026-10-12" },
      },
      expenses: {
        overall: row(
          null,
          "300.00",
          "500.00",
          change("-200.00", "40.0", "gain"),
          "400.00",
          change("-100.00", "25.0", "gain"),
        ),
        categories: [
          row(
            C.food,
            "95.00",
            "300.00",
            change("-205.00", "68.3", "gain"),
            "90.00",
            change("5.00", "5.6", "loss-soft"),
          ),
          row(
            C.cafe,
            "260.00",
            "200.00",
            change("60.00", "30.0", "loss"),
            "270.00",
            change("-10.00", "3.7", "gain-soft"),
          ),
        ],
      },
    });
  const openRunning = async (body: ReturnType<typeof running>, base = "previous") => {
    open(
      api(() => ({ status: 200, body })),
      `#/planning/budget/compare?type=month&period=2026-11&base=${base}`,
      "2026-11-12",
    );
    await screen.findByText(/Листопад 2026 триває/);
  };

  it("BUD-06@poc AC16: says «триває» with the dates of the data, names the column so, and under the plan shows what is left instead of a difference", async () => {
    await openRunning(running());
    expect(plain(document.querySelector('[data-note="in-progress"]')!.textContent)).toBe(
      "Листопад 2026 триває: дані за 1–12 лист. 2026. План поточного місяця враховано цілком.",
    );
    const table = tableOf("Витрати");
    expect(within(table).getByRole("columnheader", { name: "Листопад 2026 · триває" })).toBeTruthy();
    const food = cells(rowOf(table, "Продукти"));
    expect(food[3]).toBe("залишилось 205 €");
    expect(food[3]).not.toContain("▼");
    expect(rowOf(table, "Продукти").querySelector(".cmp-tone--gain")).toBeNull();
    // Over the plan already is a fact of today: it stays.
    expect(cells(rowOf(table, "Кафе і ресторани"))[3]).toContain("▲ 60 €");
    expect(cells(rowOf(table, "Усього витрат"))[3]).toBe("залишилось 200 €");
    // The same dates of the previous month compare like with like.
    expect(cells(rowOf(table, "Усього витрат"))[5]).toContain("▼ 100 €");
  });

  it("BUD-06@poc FR 12: against a whole base (the full previous period, an average) less so far is not shown as a difference", async () => {
    for (const [base, full] of [
      ["previous", true],
      ["avg3", false],
    ] as const) {
      await openRunning(running(base, full), base);
      expect(cells(rowOf(tableOf("Витрати"), "Усього витрат"))[5]).toBe("триває");
      expect(cells(rowOf(tableOf("Витрати"), "Продукти"))[5]).toContain("▲ 5 €");
      cleanup();
    }
  });

  it("BUD-06@poc FR 12: a finished period has no «триває»", async () => {
    open(api());
    await screen.findByRole("table", { name: "Витрати" });
    expect(document.body.textContent).not.toContain("триває");
    expect(document.body.textContent).not.toContain("залишилось");
  });

  it("BUD-06@poc FR 12: «Рік: план і факт» — the running month and the running year say «триває» instead of an under-plan difference", async () => {
    open(api(), "#/planning/budget/compare?type=month&period=2026-10&view=year", "2026-11-12");
    const table = await screen.findByRole("table", { name: /план і факт за місяцями/ });
    const all = cells(rowOf(table, "Усього витрат"));
    expect(all.at(-1)).toBe("триває");
    expect(all[11]).toContain("триває");
    expect(all.filter((t) => t.includes("триває"))).toHaveLength(2);
    // A finished month keeps its difference.
    expect(all[10]).toContain("▼");
  });

  it("BUD-06@poc FR 12: «Рік: план і факт» — «триває» also when the actual equals the plan or there is no plan; an excess shows; neither plan nor actual keeps the dash", async () => {
    const body = yearBody();
    // November (index 10) is running; `plan` null — no plan in any month.
    const line = (fact: string, plan: string | null, diff: ReturnType<typeof change> | null) => ({
      cells: body.months.map((m) => ({
        fact: m.mode === "future" ? null : eur(fact),
        plan: plan === null ? null : eur(plan),
        difference: m.mode === "future" ? null : diff,
      })),
      total: eur(fact),
      plan: plan === null ? null : eur(plan),
      difference: diff,
    });
    const equal = change("0.00", "0.0", "none");
    const over = change("20.00", "20.0", "loss");
    open(
      api(undefined, {
        ...body,
        income: line("2800.00", "2800.00", equal),
        groups: [
          {
            groupId: G.daily,
            ...line("120.00", "100.00", over),
            categories: [
              { categoryId: C.food, ...line("120.00", "100.00", over) },
              { categoryId: C.cafe, ...line("40.00", null, null) },
              { categoryId: C.fuel, ...line("0.00", null, null) },
            ],
          },
        ],
      }),
      "#/planning/budget/compare?type=month&period=2026-10&view=year",
      "2026-11-12",
    );
    const table = await screen.findByRole("table", { name: /план і факт за місяцями/ });
    const running = (name: string) => [cells(rowOf(table, name))[11], cells(rowOf(table, name)).at(-1)];
    const [income, total] = running("Дохід");
    expect(income).toContain("триває");
    expect(total).toBe("триває");
    expect(running(NAMES[C.cafe]!)[0]).toContain("триває");
    expect(running(NAMES[C.cafe]!)[1]).toBe("триває");
    expect(running(NAMES[C.food]!).join()).not.toContain("триває");
    expect(running(NAMES[C.food]!)[1]).toContain("▲");
    expect(running(NAMES[C.fuel]!).join()).not.toContain("триває");
    expect(running(NAMES[C.fuel]!)[1]).toBe("–");
  });

  it("BUD-06@poc FR 12: a long period heading wraps and ends where its amounts end", () => {
    const css = readFileSync(join(process.cwd(), "src/planning/compare/compare.css"), "utf8");
    expect(css).toMatch(/\.cmp-body \.ws-dtable th\.ws-dtable-end \{\s*white-space: normal;/);
  });
});
