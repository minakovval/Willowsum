import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider, colors } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Reply } from "../../auth/testing.tsx";
import { filtersFromHash } from "../../transactions/filters.ts";
import { shiftMonth } from "../budget/model.ts";
import { TrendScreen } from "./TrendScreen.tsx";
import { MAX_MONTHS, windows } from "./model.ts";

/**
 * BUD-16@poc b) (wave 2, row 133): S-133 «Тренд» on `GET /v1/budget/trend` (BUD-16a), `GET /v1/budget` and the
 * categories. Only the screen is rendered (no shell, no router). Board: PocPlanTrend, texts: PocPlanTrendTexts.
 * Today is 2026-11-19 unless a test says otherwise: the last completed period is 2026-10. The amounts are synthetic.
 */
const money = (amount: string) => ({ amount, currency: "EUR" });
const BUDGET = (firstPeriod: string) => ({
  budget: { id: "b0000000-0000-4000-8000-000000000001", currency: "EUR", firstPeriod },
});
const GROCERIES = "c0000000-0000-4000-8000-000000000001";
const LONG = "Дуже довга назва категорії витрат на побутові потреби родини з трьома дітьми";
const TREE = {
  groups: [
    {
      id: "9a000000-0000-4000-8000-000000000001",
      kind: "expense",
      name: "Щоденне",
      categories: [
        { id: GROCERIES, kind: "expense", name: "Продукти", hidden: false },
        { id: "c0000000-0000-4000-8000-000000000002", kind: "expense", name: LONG, hidden: false },
        { id: "c0000000-0000-4000-8000-000000000003", kind: "expense", name: "Прихована", hidden: true },
      ],
    },
  ],
};

/** The spending of a month is 2 000 + 10 × its month number, the plan 3 000 (4 800 in 2026-11), the income 5 500. */
function trendOf(from: string, to: string, over: (period: string) => object = () => ({})) {
  const months = [];
  for (let p = from; p <= to; p = shiftMonth(p, 1)) {
    const n = Number(p.slice(5));
    months.push({
      period: p,
      mode: "past",
      spent: money(`${2000 + n * 10}.50`),
      income: money("5500.00"),
      plan: p === "2026-11" ? money("4800.00") : money("3000.00"),
      ...over(p),
    });
  }
  return { currency: "EUR", approximate: { nearestRateCount: 0, unavailableCount: 0 }, months };
}

interface Options {
  first?: string;
  budget?: Reply;
  trend?: Reply;
  over?: (period: string) => object;
}
function setup(o: Options = {}) {
  const queries: URLSearchParams[] = [];
  const api = fakeApi({
    "GET /v1/budget": o.budget ?? { status: 200, body: BUDGET(o.first ?? "2025-01") },
    "GET /v1/categories": { status: 200, body: TREE },
    "GET /v1/budget/trend": (_call, url) => {
      queries.push(url.searchParams);
      return (
        o.trend ?? {
          status: 200,
          body: trendOf(url.searchParams.get("from")!, url.searchParams.get("to")!, o.over),
        }
      );
    },
  });
  return { api, queries };
}

function open(o: Options = {}, today = "2026-11-19", locale: "uk" | "en" = "uk") {
  const s = setup(o);
  render(
    <I18nProvider initialLocale={locale}>
      <HideAmountsProvider initialHidden={false}>
        <AuthApiProvider value={s.api.client}>
          <TrendScreen today={today} />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );
  return s;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  window.location.hash = "#/planning/budget/trend";
});
afterEach(cleanup);

/** The screen's own table; the chart carries a second, hidden alternative table (CHT-00@accounts AC3). */
const screenTable = () => screen.getByRole("table", { name: "Витрати, бюджет і дохід за періодами" });
const bars = () => screen.findAllByRole("button", { name: /^Витрати, / });
const lastQuery = (q: URLSearchParams[]) => q.at(-1)!;

describe("BUD-06@poc FR 7: S-133 «Тренд»", () => {
  it("BUD-06@poc FR 7: 12 completed periods as columns with the plan marks and no lines, the category filter and the period switch «1М · 3М · 1Р · Усе» on «1Р»", async () => {
    const { queries } = open();
    expect(await bars()).toHaveLength(12);
    expect(lastQuery(queries).get("from")).toBe("2025-11");
    expect(lastQuery(queries).get("to")).toBe("2026-10");
    const legend = plain(document.body.textContent);
    expect(legend).toContain("План");
    expect(document.querySelectorAll(".ws-chart-target-mark")).toHaveLength(12);
    expect(document.querySelector("path.ws-chart-line, path.ws-chart-step-path")).toBeNull();
    expect((screen.getByRole("combobox", { name: "Категорія" }) as HTMLSelectElement).value).toBe("");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.nextElementSibling?.textContent)).toEqual(["1М", "3М", "1Р", "Усе"]);
    expect((screen.getByRole("radio", { name: "1Р" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Витрати за завершені періоди · Листопад 2025 – Жовтень 2026/)).toBeTruthy();
    expect(
      screen.getByText(/найвищі — Грудень 2025 \(2 120 €\), найнижчі — Січень 2026 \(2 010 €\)/),
    ).toBeTruthy();
  });

  it("BUD-06@poc FR 7: the view button of the chart card opens the menu where only «Стовпчики» can be picked", async () => {
    open();
    await bars();
    fireEvent.click(screen.getByRole("button", { name: "Вигляд: Стовпчики" }));
    expect(
      screen.getAllByRole("menuitemradio").map((i) => [i.textContent, i.getAttribute("aria-disabled")]),
    ).toEqual([
      ["Стовпчики", null],
      ["Лінії", "true"],
      ["Відхилення", "true"],
    ]);
  });

  it("BUD-06@poc FR 7: «1М», «3М», «1Р» ask for the last 1, 3 and 12 completed periods; «Усе» for all periods of the budget", async () => {
    const { queries } = open({ first: "2026-02" });
    await bars();
    for (const [name, from, count] of [
      ["1М", "2026-10", 1],
      ["3М", "2026-08", 3],
      ["Усе", "2026-02", 9],
      ["1Р", "2026-02", 9],
    ] as const) {
      fireEvent.click(screen.getByRole("radio", { name }));
      await waitFor(() => expect(lastQuery(queries).get("from")).toBe(from));
      expect(lastQuery(queries).get("to")).toBe("2026-10");
      await waitFor(() => expect(screen.getAllByRole("button", { name: /^Витрати, / })).toHaveLength(count));
    }
  });

  it("BUD-06@poc FR 7: the category filter sends the category and lists the visible expense categories", async () => {
    const { queries } = open();
    await bars();
    const select = screen.getByRole("combobox", { name: "Категорія" });
    await waitFor(() => expect(within(select).getAllByRole("option").length).toBeGreaterThan(1));
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Усі", "Продукти", LONG]);
    fireEvent.change(select, { target: { value: GROCERIES } });
    await waitFor(() => expect(lastQuery(queries).get("categoryId")).toBe(GROCERIES));
  });

  it("BUD-06@poc FR 7: a column opens the transactions of its month", async () => {
    open();
    const march = (await bars()).find((b) =>
      /березень 2026|Березень 2026/i.test(b.getAttribute("aria-label") ?? ""),
    )!;
    fireEvent.click(march);
    expect(window.location.hash).toBe("#/money/transactions?from=2026-03-01&to=2026-03-31");
    expect(filtersFromHash(window.location.hash)).toMatchObject({
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
    });
  });

  it("BUD-06@poc AC3: with the category «Продукти» chosen, a column opens the transactions of its month filtered by that category", async () => {
    open();
    await bars();
    const select = screen.getByRole("combobox", { name: "Категорія" });
    await waitFor(() => expect(within(select).getAllByRole("option").length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: GROCERIES } });
    const march = await waitFor(() => {
      const b = screen
        .getAllByRole("button", { name: /^Витрати, / })
        .find((x) => /березень 2026/i.test(x.getAttribute("aria-label") ?? ""));
      expect(b).toBeDefined();
      return b!;
    });
    fireEvent.click(march);
    expect(filtersFromHash(window.location.hash)).toMatchObject({
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      categories: [GROCERIES],
    });
  });

  it("BUD-06@poc FR 10: the columns and the rows of the table open from the keyboard", async () => {
    open();
    const column = (await bars())[0]!;
    column.focus();
    expect(document.activeElement).toBe(column);
    fireEvent.keyDown(column, { key: "Enter" });
    fireEvent.click(column);
    expect(window.location.hash).toMatch(/^#\/money\/transactions\?from=2025-11-01&to=2025-11-30$/);
    window.location.hash = "#/planning/budget/trend";
    const row = screen.getByRole("row", { name: /Відкрити транзакції: Грудень 2025/ });
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(window.location.hash).toBe("#/money/transactions?from=2025-12-01&to=2025-12-31");
  });

  it("BUD-06@poc FR 7: the table repeats the chart's numbers and sorts by a column", async () => {
    open();
    await bars();
    const table = screen.getByRole("table", { name: "Витрати, бюджет і дохід за періодами" });
    expect(within(table).getAllByRole("row")).toHaveLength(13);
    // The table lists the latest period first, as the board does.
    expect(plain(within(table).getAllByRole("row")[1]!.textContent)).toContain("Жовтень 2026");
    expect(plain(within(table).getByRole("row", { name: /Жовтень 2026/ }).textContent)).toContain("2 100 €");
    fireEvent.click(within(table).getByRole("button", { name: /^Витрати(?! −)/ }));
    const first = within(table).getAllByRole("row")[1]!;
    expect(plain(first.textContent)).toContain("Грудень 2025");
    fireEvent.click(within(table).getByRole("button", { name: /^Витрати(?! −)/ }));
    expect(plain(within(table).getAllByRole("row")[1]!.textContent)).toContain("Січень 2026");
  });

  it("CHT-00@accounts FR 6: the screen has one table — its own; the chart keeps its text summary but adds no second table", async () => {
    open();
    await bars();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(document.querySelector("table[data-chart-table]")).toBeNull();
    expect(document.querySelector("[data-chart-summary]")!.textContent).toBeTruthy();
  });

  it("DS-04@poc FR 2: every amount of the trend table is in whole units, «Факт − план» too", async () => {
    open({});
    await bars();
    const cells = within(screenTable()).getAllByRole("cell");
    const amounts = cells.map((c) => plain(c.textContent)).filter((text) => text.includes("€"));
    expect(amounts.length).toBeGreaterThan(0);
    for (const text of amounts) expect(text).not.toMatch(/\d,\d/);
  });

  it("DS-04@poc FR 2: «Факт − план» below one unit reads «менше 1 €» with the direction, an exact zero «– 0 €»", async () => {
    const spent: Record<string, string> = {
      "2026-10": "3000.40",
      "2026-09": "2999.60",
      "2026-08": "3000.00",
    };
    open({ over: (p) => (spent[p] ? { spent: money(spent[p]) } : {}) });
    const table = await screen.findByRole("table");
    const row = (name: RegExp) => plain(within(table).getByRole("row", { name }).textContent);
    expect(row(/Жовтень 2026/)).toContain("▲ менше 1 €зросло на менше 1 євро");
    expect(row(/Вересень 2026/)).toContain("▼ менше 1 €знизилось на менше 1 євро");
    expect(row(/Серпень 2026/)).toContain("– 0 €");
  });

  it("BUD-06@poc FR 1: the difference column of the trend is named «Витрати − план», as the column «Витрати» it counts from", async () => {
    open({});
    await bars();
    const heads = within(screenTable())
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(heads).toContain("Витрати − план");
    expect(heads).not.toContain("Факт − план");
  });

  it("BUD-06@poc FR 7: «Факт − план» shows the arrow and the amount, and «—» for a month without a plan", async () => {
    open({ over: (p) => (p === "2026-10" ? { plan: null } : {}) });
    await bars();
    const row = (name: RegExp) => within(screenTable()).getByRole("row", { name });
    expect(plain(row(/Березень 2026/).textContent)).toContain("▼ 970 €");
    expect(plain(row(/Жовтень 2026/).textContent)).toMatch(/—\s*—\s*5 500 €$|2 100 €——/);
  });
});

describe("BUD-16@poc: the plan line", () => {
  it("BUD-16@poc AC1: the plan of a completed November is 4 800 € (the sum of its limits), without marks of a method change", async () => {
    open({ first: "2026-09" }, "2026-12-03");
    expect(await bars()).toHaveLength(3);
    const november = within(screenTable()).getByRole("row", { name: /Листопад 2026/ });
    expect(plain(november.textContent)).toContain("4 800 €");
    const text = plain(document.body.textContent).toLowerCase();
    expect(text).not.toContain("метод");
    expect(screen.queryByRole("tab", { name: /Метод/ })).toBeNull();
  });

  it("BUD-16@poc FR 5: the screen states facts: no advice, only amounts, periods and differences", async () => {
    open();
    await bars();
    const text = plain(document.body.textContent).toLowerCase();
    for (const advice of ["рекомендуємо", "варто", "радимо", "порада"]) expect(text).not.toContain(advice);
  });
});

describe("BUD-06@poc FR 7, #603: «Усе» in windows of 120 months", () => {
  it("BUD-06@poc FR 7: «Усе» — windows() splits a range into requests of at most 120 months, in order, without a gap", () => {
    expect(MAX_MONTHS).toBe(120);
    expect(windows("2026-01", "2026-10")).toEqual([["2026-01", "2026-10"]]);
    expect(windows("2014-01", "2023-12")).toEqual([["2014-01", "2023-12"]]);
    expect(windows("2014-01", "2026-10")).toEqual([
      ["2014-01", "2023-12"],
      ["2024-01", "2026-10"],
    ]);
    expect(windows("2000-01", "2026-10").map(([f, t]) => [f, t])).toHaveLength(3);
  });

  it("BUD-06@poc FR 7: «Усе» of a space with 13 years of history asks twice (120 and 33 months) and shows every period once", async () => {
    const { queries } = open({ first: "2014-01" });
    await bars();
    fireEvent.click(screen.getByRole("radio", { name: "Усе" }));
    await waitFor(() => expect(queries.filter((q) => q.get("from") === "2024-01")).toHaveLength(1));
    const asked = queries.slice(-2).map((q) => [q.get("from"), q.get("to")]);
    expect(asked).toEqual([
      ["2014-01", "2023-12"],
      ["2024-01", "2026-10"],
    ]);
    await waitFor(() =>
      expect(screen.getByRole("table", { name: "Витрати, бюджет і дохід за періодами" })).toBeTruthy(),
    );
    await waitFor(() => expect(within(screenTable()).getAllByRole("row")).toHaveLength(1 + 154));
  });
});

describe("BUD-16@poc b): states", () => {
  it("BUD-16@poc b) loading: a skeleton of the chart's height while the data loads", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((resolve) => (release = resolve));
    const api = fakeApi({
      "GET /v1/budget": () => pending,
      "GET /v1/categories": { status: 200, body: TREE },
      "GET /v1/budget/trend": (_c, url) => ({
        status: 200,
        body: trendOf(url.searchParams.get("from")!, url.searchParams.get("to")!),
      }),
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={api.client}>
          <TrendScreen today="2026-11-19" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(document.querySelector(".ws-skeleton")).not.toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    release({ status: 200, body: BUDGET("2025-01") });
    await bars();
    expect(document.querySelector(".ws-skeleton")).toBeNull();
  });

  it("BUD-16@poc b) empty: no budget yet — «Ще немає завершених періодів», no table", async () => {
    open({ budget: { status: 200, body: { budget: null } } });
    expect(await screen.findByText("Ще немає завершених періодів")).toBeTruthy();
    expect(screen.getByText("Тренд з'явиться, коли закінчиться перший місяць бюджету.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("BUD-16@poc b) empty: a budget that began this month has no completed period", async () => {
    const { queries } = open({ first: "2026-11" });
    expect(await screen.findByText("Ще немає завершених періодів")).toBeTruthy();
    expect(queries).toHaveLength(0);
  });

  it("BUD-16@poc b) error: «Не вдалося завантажити тренд» with the support code, and «Спробувати ще раз» loads it again", async () => {
    let fail = true;
    const api = fakeApi({
      "GET /v1/budget": { status: 200, body: BUDGET("2025-01") },
      "GET /v1/categories": { status: 200, body: TREE },
      "GET /v1/budget/trend": (_c, url) =>
        fail
          ? problem(500, "INTERNAL")
          : {
              status: 200,
              body: trendOf(url.searchParams.get("from")!, url.searchParams.get("to")!),
            },
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={api.client}>
          <TrendScreen today="2026-11-19" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByText("Не вдалося завантажити тренд")).toBeTruthy();
    expect(plain(document.body.textContent)).toContain("Код: 0123456789abcdef0123456789abcdef");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await bars()).toHaveLength(12);
  });

  it("BUD-16@poc b) one point: «1М» shows one column, a note and no highest / lowest line", async () => {
    open();
    await bars();
    fireEvent.click(screen.getByRole("radio", { name: "1М" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Витрати, / })).toHaveLength(1));
    expect(screen.getByText(/Один завершений період: на графіку одна точка\./)).toBeTruthy();
    expect(plain(document.body.textContent)).not.toContain("найвищі");
    expect(within(screenTable()).getAllByRole("row")).toHaveLength(2);
  });

  it("BUD-16@poc b) the hatched «з цілей» part is not drawn: the server does not return it", async () => {
    open();
    await bars();
    expect(plain(document.body.textContent)).not.toContain("з цілей");
    expect(plain(document.body.textContent).toLowerCase()).not.toContain("з них з цілей");
  });
});

describe("BUD-16@poc b): texts and long names", () => {
  it("BUD-16@poc b) en: every text of the screen is English, none is left in Ukrainian", async () => {
    open({}, "2026-11-19", "en");
    await screen.findAllByRole("button", { name: /^Spending, / });
    expect(screen.getByRole("combobox", { name: "Category" })).toBeTruthy();
    expect((screen.getByRole("radio", { name: "1Y" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "View: Columns" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Spending, budget and income by period" })).toBeTruthy();
    // The names of the user's categories are data, not texts of the screen.
    const copy = document.body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("option").forEach((o) => o.remove());
    expect(copy.textContent!.match(/[А-Яа-яІіЇїЄє]+/g)).toBeNull();
  });

  it("BUD-16@poc b) a category with a very long name stays in the filter and the page keeps one column", async () => {
    open();
    await bars();
    const select = screen.getByRole("combobox", { name: "Категорія" });
    await waitFor(() => expect(within(select).getByRole("option", { name: LONG })).toBeTruthy());
    fireEvent.change(select, { target: { value: "c0000000-0000-4000-8000-000000000002" } });
    expect(await bars()).toHaveLength(12);
  });
});

describe("CMP-72@poc AC5: the period of the trend chart", () => {
  it("CMP-72@poc AC5: the chart's period is the switch «1М · 3М · 1Р · Усе», and the period picker (type of period, «‹ ›») is not on the page", async () => {
    open();
    await bars();
    expect(screen.getAllByRole("radio").map((r) => r.nextElementSibling?.textContent)).toEqual([
      "1М",
      "3М",
      "1Р",
      "Усе",
    ]);
    expect(document.querySelector(".ws-period-picker")).toBeNull();
    expect(screen.queryByRole("button", { name: /Тип періоду/ })).toBeNull();
  });
});

describe("UX guide 19.2: the years under the columns of «Тренд»", () => {
  it("UX guide 19.2: with more than 12 months January is named by its year, four digits", async () => {
    // The chart's width on a desktop; jsdom itself measures nothing.
    const width = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 1000, height: 40, top: 0, left: 0, right: 1000, bottom: 40 } as DOMRect);
    open();
    await bars();
    fireEvent.click(screen.getByRole("radio", { name: "Усе" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Витрати, / }).length).toBe(22));
    const texts = [...document.querySelectorAll("svg text")].map((e) => e.textContent ?? "");
    expect(texts).toContain("2026");
    expect(texts.filter((x) => /\D 2[0-9]$/.test(x))).toEqual([]);
    width.mockRestore();
  });
});

describe("DS-01@poc AC35: the view button of the «Тренд» card", () => {
  it("DS-01@poc AC35: the menu ticks «Стовпчики» and greys «Лінії» and «Відхилення» with the note; picking a greyed one by click, Enter or Space changes nothing and the card stays «Стовпчики»", async () => {
    open();
    await bars();
    const views = screen.getAllByRole("button", { name: /^Вигляд: / });
    expect(views).toHaveLength(1);
    const view = views[0]!;
    expect(view.getAttribute("aria-label")).toBe("Вигляд: Стовпчики");
    expect(view.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.mouseEnter(view);
    expect(screen.getByRole("tooltip").textContent).toBe("Вигляд: Стовпчики");
    fireEvent.mouseLeave(view);
    act(() => view.focus());
    fireEvent.click(view);
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      ["Стовпчики", "true"],
      ["Лінії", "false"],
      ["Відхилення", "false"],
    ]);
    expect(items.map((i) => i.getAttribute("aria-disabled"))).toEqual([null, "true", "true"]);
    expect(screen.getByText("Сірі вигляди з'являться пізніше")).toBeTruthy();
    for (const item of items.slice(1)) {
      fireEvent.click(item); // Enter and Space on a native button are a click
      fireEvent.keyDown(item, { key: "Enter" });
      fireEvent.keyDown(item, { key: " " });
    }
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(view.getAttribute("aria-label")).toBe("Вигляд: Стовпчики");
    expect(await bars()).toHaveLength(12);
  });
});

describe("BUD-01@PoC FR 10: the columns of one category are its colour", () => {
  it("BUD-01@PoC FR 10: «Усі категорії» keeps the series colour, a chosen category takes the colour of its card", async () => {
    const card = colors["chart-cat-1"].light;
    const tree = structuredClone(TREE);
    Object.assign(tree.groups[0]!.categories[0]!, { color: card });
    const api = fakeApi({
      "GET /v1/budget": { status: 200, body: BUDGET("2025-01") },
      "GET /v1/categories": { status: 200, body: tree },
      "GET /v1/budget/trend": (_call, url) => ({
        status: 200,
        body: trendOf(url.searchParams.get("from")!, url.searchParams.get("to")!),
      }),
    });
    render(
      <I18nProvider initialLocale="uk">
        <HideAmountsProvider initialHidden={false}>
          <AuthApiProvider value={api.client}>
            <TrendScreen today="2026-11-19" />
          </AuthApiProvider>
        </HideAmountsProvider>
      </I18nProvider>,
    );
    await bars();
    const painted = () => document.querySelector(".ws-chart")!.innerHTML;
    expect(painted()).not.toContain(card);
    await screen.findByRole("option", { name: "Продукти" });
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія" }), { target: { value: GROCERIES } });
    await waitFor(() => expect(painted()).toContain(card));
  });
});
