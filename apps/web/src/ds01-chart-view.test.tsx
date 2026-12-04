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
 * DS-01@PoC FR27: every chart card in the app has in its header the one shared `ChartViewButton` (CMP-59 compact
 * icon button): one view, its default, shown inactive with the tooltip and the name «Вигляд: <view>». The cards:
 * «Тренд» (Стовпчики), «Грошовий потік» — «Куди пішов дохід» (Смуга) and «Чистий потік» (Стовпчики), the account's
 * balance (Графік), the debt balance (Лінії) and the goal's «Проєкція» (Лінії). The savings-rate line of «Грошовий
 * потік» has no button (BUD-08@PoC FR 10: one percent series). The gallery (`pages/`) is not a product screen.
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

const CARDS: Record<string, string[]> = {
  "accounts/BalanceChart.tsx": ["chart"],
  "debts/ScheduleChart.tsx": ["lines"],
  "planning/flow/FlowScreen.tsx": ["band", "bars"],
  "planning/goals/GoalProjection.tsx": ["lines"],
  "planning/trend/TrendScreen.tsx": ["bars"],
};

const eur = (amount: string) => ({ amount, currency: "EUR" });

function expectInactive(name: string) {
  const views = screen.getAllByRole("button", { name: /^Вигляд: / });
  expect(views).toHaveLength(1);
  const view = views[0]!;
  expect(view.getAttribute("aria-label")).toBe(name);
  expect(view.getAttribute("aria-disabled")).toBe("true");
  expect(view.hasAttribute("disabled")).toBe(false);
  expect(view.classList.contains("ws-chart-view")).toBe(true);
  fireEvent.mouseEnter(view);
  expect(screen.getByRole("tooltip").textContent).toBe(name);
  fireEvent.mouseLeave(view);
  act(() => view.focus());
  expect(screen.getByRole("tooltip").textContent).toBe(name);
  fireEvent.click(view);
  fireEvent.keyDown(view, { key: "Enter" });
  expect(screen.queryByRole("menu")).toBeNull();
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("DS-01@PoC FR27: every chart card has the one view button", () => {
  it("DS-01@PoC FR27: every product file that draws a chart puts the shared ChartViewButton with its one default view in the card header; no screen builds its own", () => {
    const charts = sources
      .filter((s) => /<(BarChart|LineChart|FlowBand)\b|debts-chart-svg/.test(s.text))
      .map((s) => s.file)
      .sort();
    expect(charts).toEqual(Object.keys(CARDS).sort());
    for (const [file, views] of Object.entries(CARDS)) {
      const text = sources.find((s) => s.file === file)!.text;
      const used = [...text.matchAll(/<ChartViewButton view="(\w+)"/g)].map((m) => m[1]);
      expect({ file, views: used.sort() }).toEqual({ file, views: [...views].sort() });
    }
    const own = sources.filter((s) =>
      /\.view"\)\}?\s*aria-disabled|"debts\.chart\.view"|"trend\.view"/.test(s.text),
    );
    expect(own.map((s) => s.file)).toEqual([]);
  });

  it("DS-01@PoC FR27: the account balance, the debt balance and the goal «Проєкція» show the inactive button on hover, focus and click", () => {
    render(
      <I18nProvider>
        <BalanceChartTools range="3m" onRange={() => undefined} />
      </I18nProvider>,
    );
    expectInactive("Вигляд: Графік");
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
    expectInactive("Вигляд: Лінії");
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
    expectInactive("Вигляд: Лінії");
  });
});

describe("DS-01@PoC FR27: the gallery case", () => {
  it("DS-01@PoC FR27: the Charts gallery shows the view button for each default view, inactive, in uk and en", () => {
    for (const [locale, names] of [
      ["uk", ["Вигляд: Стовпчики", "Вигляд: Смуга", "Вигляд: Лінії", "Вигляд: Графік"]],
      ["en", ["View: Columns", "View: Band", "View: Lines", "View: Chart"]],
    ] as const) {
      const { container, unmount } = render(
        <I18nProvider initialLocale={locale}>
          <ChartsDemo />
        </I18nProvider>,
      );
      const box = container.querySelector<HTMLElement>('[data-case="view-button"]')!;
      const buttons = [...box.querySelectorAll("button")];
      expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(names);
      expect(buttons.every((b) => b.getAttribute("aria-disabled") === "true")).toBe(true);
      unmount();
    }
  });
});
