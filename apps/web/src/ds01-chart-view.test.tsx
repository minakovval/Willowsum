import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { BalanceChartTools } from "./accounts/BalanceChart.tsx";
import { resetAuthState } from "./auth/testing.tsx";
import { ScheduleChart } from "./debts/ScheduleChart.tsx";
import { ChartsDemo } from "./pages/ChartsDemo.tsx";
import { GoalProjection } from "./planning/goals/GoalProjection.tsx";
import type { Goal } from "./planning/goals/model.ts";

/**
 * DS-01@poc FR27: a chart card that has planned views has in its header the one shared `ChartViewButton`: a menu of
 * the planned views, the built one ticked, the others greyed. The cards: «Тренд» (Стовпчики, Лінії, Відхилення),
 * «Грошовий потік» — «Куди пішов дохід» (Смуга, Кільце, Водоспад) and «Чистий потік» (Стовпчики, Лінії) — and the
 * goal's «Проєкція» (Лінії, Стовпчики). No button on the account's balance and the debt charts: no other view is
 * planned. The savings-rate line has none either (BUD-08@poc FR 10). The gallery (`pages/`) is not a product screen.
 */
const here = dirname(fileURLToPath(import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const sources = walk(here)
  .filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f) && !/\/pages\//.test(f))
  .map((f) => ({ file: f.slice(here.length + 1), text: readFileSync(f, "utf8") }));

const CARDS: Record<string, string[][]> = {
  "accounts/BalanceChart.tsx": [],
  "debts/ScheduleChart.tsx": [],
  "planning/flow/FlowScreen.tsx": [
    ["band", "donut", "waterfall"],
    ["bars", "lines"],
  ],
  "planning/goals/GoalProjection.tsx": [["lines", "bars"]],
  "planning/trend/TrendScreen.tsx": [["bars", "lines", "deviation"]],
};

const eur = (amount: string) => ({ amount, currency: "EUR" });

const noViewButton = () => expect(screen.queryAllByRole("button", { name: /^Вигляд: / })).toHaveLength(0);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("DS-01@poc FR27: the view button of the chart cards", () => {
  it("DS-01@poc FR27: every product file that draws a chart puts the shared ChartViewButton with its planned views in the card header, or none; no screen builds its own", () => {
    const charts = sources
      .filter((s) => /<(BarChart|LineChart|FlowBand)\b|debts-chart-svg/.test(s.text))
      .map((s) => s.file)
      .sort();
    expect(charts).toEqual(Object.keys(CARDS).sort());
    for (const [file, views] of Object.entries(CARDS)) {
      const text = sources.find((s) => s.file === file)!.text;
      const used = [...text.matchAll(/<ChartViewButton views=\{(\[[^\]]*\])\}/g)].map((m) =>
        JSON.stringify(JSON.parse(m[1]!)),
      );
      expect({ file, views: used.sort() }).toEqual({
        file,
        views: views.map((v) => JSON.stringify(v)).sort(),
      });
      expect(text.match(/<ChartViewButton\b/g)?.length ?? 0).toBe(views.length);
    }
    const own = sources.filter((s) =>
      /\.view"\)\}?\s*aria-disabled|"debts\.chart\.view"|"trend\.view"/.test(s.text),
    );
    expect(own.map((s) => s.file)).toEqual([]);
  });

  it("DS-01@poc FR27: the account balance and the debt balance charts have no view button; the goal «Проєкція» has it with «Стовпчики» greyed", () => {
    render(
      <I18nProvider>
        <BalanceChartTools range="3m" onRange={() => undefined} />
      </I18nProvider>,
    );
    noViewButton();
    cleanup();
    render(
      <I18nProvider>
        <ScheduleChart
          base={[
            { month: "2026-12", balance: eur("1000.00") },
            { month: "2027-01", balance: eur("900.00") },
          ]}
          scenario={[
            { month: "2026-12", balance: eur("1000.00") },
            { month: "2027-01", balance: eur("800.00") },
          ]}
          currency="EUR"
          busy={false}
        />
      </I18nProvider>,
    );
    noViewButton();
    cleanup();
    const goal = {
      achieved: false,
      collected: eur("1000.00"),
      contributions: [],
      createdOn: "2026-07-14",
      forecastDate: "2027-03-01",
      id: "a0000000-0000-4000-8000-000000000001",
      name: "Відпустка в Італії",
      pace: eur("250.00"),
      part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("1000.00") },
      spends: [],
      target: eur("4000.00"),
      targetDate: "2027-07-01",
    } as unknown as Goal;
    render(
      <I18nProvider>
        <GoalProjection goal={goal} today="2026-11-02" />
      </I18nProvider>,
    );
    const view = screen.getByRole("button", { name: "Вигляд: Лінії" });
    fireEvent.mouseEnter(view);
    expect(screen.getByRole("tooltip").textContent).toBe("Вигляд: Лінії");
    fireEvent.mouseLeave(view);
    act(() => view.focus());
    fireEvent.click(view);
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-disabled")])).toEqual([
      ["Лінії", null],
      ["Стовпчики", "true"],
    ]);
  });
});

describe("DS-01@poc FR27: the gallery case", () => {
  it("DS-01@poc FR27: the Charts gallery shows the view button of each card with planned views, in uk and en", () => {
    for (const [locale, names] of [
      ["uk", ["Вигляд: Стовпчики", "Вигляд: Смуга"]],
      ["en", ["View: Columns", "View: Band"]],
    ] as const) {
      const { container, unmount } = render(
        <I18nProvider initialLocale={locale}>
          <ChartsDemo />
        </I18nProvider>,
      );
      const box = container.querySelector<HTMLElement>('[data-case="view-button"]')!;
      const buttons = [...box.querySelectorAll("button")];
      expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(names);
      expect(buttons.every((b) => b.getAttribute("aria-haspopup") === "menu")).toBe(true);
      expect(buttons.every((b) => !b.hasAttribute("aria-disabled"))).toBe(true);
      unmount();
    }
  });
});
