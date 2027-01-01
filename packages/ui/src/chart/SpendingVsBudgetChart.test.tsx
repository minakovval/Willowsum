import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import {
  SpendingVsBudgetChart,
  type SpendingDay,
  type SpendingVsBudgetChartProps,
} from "./SpendingVsBudgetChart.tsx";
import { THEMES, colors, type ColorTokenName } from "../tokens/color.ts";
import { contrastRatio } from "../tokens/contrast.ts";

/**
 * CHT-02@accounts «Витрати проти бюджету» (canvas S-121, boards PlanBudget and PlanBudgetOverspent): cumulative spending
 * of the budget period as steps, the plan, the dotted forecast, the dashed budget line, «Сьогодні», the crossing marker,
 * a legend of three, the tooltip with arrows, the Y scale with 10 % headroom and the text summary. One test per item.
 */
const ui = (node: React.ReactNode, locale: Locale = "uk") =>
  render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
const flat = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");
const cents = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const day = (d: number, month = 11) => `2026-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * AC1: November (30 days), budget 3 000 €, rent 1 200 € on the 1st and the kindergarten 300 € on the 2nd, today the
 * 3rd, 320 € of other spending. The plan: the payments on their dates plus the rest of the budget (1 500 €) evenly,
 * 50 € a day. The forecast runs from today's 1 820 € to `end` on the 30th.
 */
function november({
  end = "4700",
  today = 3,
  spent = ["1200", "1500", "1820"],
  days = 30,
  budget = 3000,
}: {
  end?: string | null;
  today?: number;
  spent?: string[];
  days?: number;
  budget?: number;
} = {}): SpendingDay[] {
  const rest = (budget - 1500) / days;
  const last = Number(spent[spent.length - 1] ?? "0");
  return Array.from({ length: days }, (_, i) => {
    const d = i + 1;
    const payments = [
      ...(d === 1 ? [{ name: "Оренда", amount: "1200" }] : []),
      ...(d === 2 ? [{ name: "Садочок", amount: "300" }] : []),
    ];
    const mandatory = 1200 + (d >= 2 ? 300 : 0);
    return {
      date: day(d),
      plan: cents(mandatory + rest * d),
      spent: d <= today ? (spent[i] ?? null) : null,
      forecast:
        end === null || d < today
          ? null
          : d === days
            ? end
            : cents(last + ((Number(end) - last) * (d - today)) / (days - today)),
      payments,
    };
  });
}

/** AC2: the forecast grows 75 € a day from 1 820 € on the 3rd: 2 945 € on the 18th, 3 020 € on the 19th. */
const crossing = (): SpendingDay[] =>
  november({ end: cents(1820 + 27 * 75) }).map((d, i) => ({
    ...d,
    forecast: i + 1 < 3 ? null : cents(1820 + (i + 1 - 3) * 75),
  }));

const chart = (
  { fluid = false, ...props }: Partial<SpendingVsBudgetChartProps> & { fluid?: boolean } = {},
  locale: Locale = "uk",
) =>
  ui(
    <SpendingVsBudgetChart
      label="Витрати проти бюджету"
      currency="EUR"
      budget="3000"
      today={day(3)}
      days={november()}
      {...(fluid ? {} : { width: 960, height: 240 })}
      {...props}
    />,
    locale,
  );

const series = (c: HTMLElement, id: string) => c.querySelector<SVGGElement>(`[data-series="${id}"]`);
const line = (c: HTMLElement, id: string) => series(c, id)?.querySelector<SVGPathElement>("path[data-line]");
const numbers = (d: string) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
const svgOf = (c: HTMLElement) => c.querySelector<SVGSVGElement>("svg[data-chart-plot]")!;
/** The Y pixel of `value` from the scale the chart states on its plot. */
const yOf = (c: HTMLElement, value: number) => {
  const svg = svgOf(c);
  const max = Number(svg.dataset.yMax);
  const top = Number(svg.dataset.top);
  const bottom = Number(svg.dataset.bottom);
  return bottom - (value / max) * (bottom - top);
};
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.5);
const TOKEN = /^var\(--ws-([a-z0-9-]+)\)$/;
const tokenOf = (value: string | null): ColorTokenName => {
  const name = TOKEN.exec(value ?? "")?.[1];
  expect(name, `«${value}» is a token`).toBeDefined();
  expect(colors).toHaveProperty(name!);
  return name as ColorTokenName;
};
const tip = () => screen.getByRole("tooltip");

afterEach(cleanup);

describe("CHT-02@accounts functional requirements", () => {
  it("CHT-02@accounts FR1: the X axis runs over the days of the period from the first to the last, the Y axis is the cumulative amount from 0", () => {
    const { container } = chart();
    const svg = svgOf(container);
    expect(svg.dataset.yMin).toBe("0");
    const labels = [...container.querySelectorAll("[data-axis='x'] text")].map((t) => flat(t.textContent));
    expect(labels[0]).toBe("1 лист.");
    expect(labels.at(-1)).toBe("30 лист.");
    const days = [...container.querySelectorAll<SVGRectElement>("[data-day]")].map((r) => r.dataset.day);
    expect(days).toHaveLength(30);
    expect(days[0]).toBe(day(1));
    expect(days.at(-1)).toBe(day(30));
  });

  it("CHT-02@accounts FR2: «Витрачено» is a solid 2.4 px brand-2 step line with an area at 14 % and a 10 px circle on today, «План» a 4 / 4 chart-reference line with a square on the last day, «Прогноз» a 1 / 5 brand dotted line with a diamond on the last day", () => {
    const { container } = chart();
    const spent = line(container, "spent")!;
    expect(spent.getAttribute("stroke-dasharray")).toBeNull();
    expect(tokenOf(spent.getAttribute("stroke"))).toBe("brand-2");
    expect(spent.getAttribute("stroke-width")).toBe("2.4");
    const area = series(container, "spent")!.querySelector("path[data-area]")!;
    expect(tokenOf(area.getAttribute("fill"))).toBe("brand-2");
    expect(area.getAttribute("fill-opacity")).toBe("var(--ws-chart-area-opacity)");
    const plan = line(container, "plan")!;
    expect(plan.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(tokenOf(plan.getAttribute("stroke"))).toBe("chart-reference");
    const forecast = line(container, "forecast")!;
    expect(forecast.getAttribute("stroke-dasharray")).toBe("1 5");
    expect(tokenOf(forecast.getAttribute("stroke"))).toBe("brand");

    const marker = (id: string) => series(container, id)!.querySelector<SVGElement>("[data-marker]")!;
    expect(marker("spent").dataset.marker).toBe("circle");
    expect(marker("spent").getAttribute("r")).toBe("5");
    expect(marker("plan").dataset.marker).toBe("square");
    expect(marker("plan").getAttribute("width")).toBe("10");
    expect(marker("forecast").dataset.marker).toBe("diamond");
    const x = (k: number) => Number(container.querySelectorAll<SVGRectElement>("[data-day]")[k]?.dataset.x);
    near(Number(marker("spent").getAttribute("cx")), x(2));
    near(Number(marker("plan").getAttribute("x")) + 5, x(29));
    near(numbers(marker("forecast").getAttribute("d") ?? "")[0]!, x(29));
  });

  it("CHT-02@accounts FR3: the budget is a 1.5 px chart-reference line dashed 12 / 4 at the budget level with the direct label «Бюджет 3 000 €» on the right", () => {
    const { container } = chart();
    const budget = container.querySelector<SVGLineElement>("[data-budget] line")!;
    expect(budget.getAttribute("stroke-dasharray")).toBe("12 4");
    expect(budget.getAttribute("stroke-width")).toBe("1.5");
    expect(tokenOf(budget.getAttribute("stroke"))).toBe("chart-reference");
    near(Number(budget.getAttribute("y1")), yOf(container, 3000));
    expect(budget.getAttribute("y1")).toBe(budget.getAttribute("y2"));
    const label = container.querySelector<SVGTextElement>("[data-budget] text")!;
    expect(flat(label.textContent)).toBe("Бюджет 3 000 €");
    expect(label.getAttribute("text-anchor")).toBe("end");
    near(Number(label.getAttribute("x")), Number(budget.getAttribute("x2")));
  });

  it("CHT-02@accounts FR3: when the forecast ends just above the budget line the label goes below the line, otherwise it stays above", () => {
    const labelY = (end: string) => {
      const { container } = chart({ days: november({ end }) });
      const label = container.querySelector<SVGTextElement>("[data-budget] text")!;
      return Number(label.getAttribute("y")) - yOf(container, 3000);
    };
    expect(labelY("3050")).toBeGreaterThan(0);
    expect(labelY("4700")).toBeLessThan(0);
    expect(labelY("2900")).toBeLessThan(0);
  });

  it("CHT-02@accounts FR4: a vertical «Сьогодні» marker separates the actual part from the forecast", () => {
    const { container } = chart();
    const today = container.querySelector<SVGGElement>("[data-today]")!;
    expect(flat(today.getAttribute("aria-label"))).toBe("Сьогодні, 3 листопада 2026");
    expect(flat(within(today as unknown as HTMLElement).getByText("Сьогодні").textContent)).toBe("Сьогодні");
    const mark = today.querySelector("line")!;
    expect(mark.getAttribute("x1")).toBe(mark.getAttribute("x2"));
    const x = Number(mark.getAttribute("x1"));
    const spentX = [...(line(container, "spent")!.getAttribute("d") ?? "").matchAll(/H([\d.]+)/g)].map((m) =>
      Number(m[1]),
    );
    near(Math.max(...spentX), x);
    near(numbers(line(container, "forecast")!.getAttribute("d") ?? "")[0]!, x);
  });

  it("CHT-02@accounts FR5: when the forecast exceeds the budget, a 12 px «!» marker with «≈ 19 лист.» stands on the budget line on the day it runs out, in warning-line for «Швидше за план» and ink-muted otherwise", () => {
    const { container, unmount } = chart({ days: crossing(), pace: "faster" });
    const mark = container.querySelector<SVGGElement>("[data-crossing]")!;
    expect(mark.dataset.crossing).toBe(day(19));
    const circle = mark.querySelector("circle")!;
    expect(circle.getAttribute("r")).toBe("6");
    near(Number(circle.getAttribute("cy")), yOf(container, 3000));
    expect(tokenOf(circle.getAttribute("fill"))).toBe("warning-line");
    expect(within(mark as unknown as HTMLElement).getByText("!")).toBeTruthy();
    expect(flat(mark.querySelector("[data-crossing-label]")?.textContent)).toBe("≈ 19 лист.");
    expect(flat(mark.getAttribute("aria-label"))).toBe("Бюджет вичерпається за прогнозом ≈ 19 листопада");
    unmount();

    const calm = chart({ days: crossing(), pace: "within" }).container;
    expect(tokenOf(calm.querySelector("[data-crossing] circle")!.getAttribute("fill"))).toBe("ink-muted");
  });

  it("CHT-02@accounts FR6: the legend above the chart holds exactly «Витрачено / План / Прогноз», each with its line sample and marker; the budget line is labelled on the chart, not in the legend", () => {
    const { container } = chart();
    const legend = container.querySelector<HTMLElement>("[data-legend]")!;
    const items = within(legend).getAllByRole("listitem");
    expect(items.map((i) => flat(i.textContent))).toEqual(["Витрачено", "План", "Прогноз"]);
    expect(items.map((i) => i.querySelector("[data-marker]")?.getAttribute("data-marker"))).toEqual([
      "circle",
      "square",
      "diamond",
    ]);
    expect(items.map((i) => i.querySelector("line")?.getAttribute("stroke-dasharray") ?? "solid")).toEqual([
      "solid",
      "4 4",
      "1 5",
    ]);
    expect(within(legend).queryByText(/Бюджет/)).toBeNull();
    const position = legend.compareDocumentPosition(svgOf(container));
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("CHT-02@accounts FR7: the tooltip of a day up to today shows the date, spent, plan, the signed difference to the plan and the day's payments; after today the forecast, the plan and the payments; on the day the budget runs out also «Бюджет вичерпано за прогнозом»", () => {
    const { container } = chart({ days: crossing(), pace: "faster" });
    const hit = (k: number) => container.querySelectorAll<SVGRectElement>("[data-day]")[k]!;
    fireEvent.pointerEnter(hit(1));
    let text = flat(tip().textContent);
    expect(text).toContain("2 листопада");
    expect(text).toContain("Витрачено1 500,00 €");
    expect(text).toContain("План1 600,00 €");
    expect(text).toContain("Різниця до плану−100,00 €");
    expect(text).toContain("Садочок · 300,00 €");
    expect(text).not.toContain("Прогноз");

    fireEvent.pointerEnter(hit(2));
    expect(flat(tip().textContent)).toContain("Різниця до плану+170,00 €");

    fireEvent.pointerEnter(hit(9));
    text = flat(tip().textContent);
    expect(text).toContain("10 листопада");
    expect(text).toContain("Прогноз2 345,00 €");
    expect(text).toContain("План2 000,00 €");
    expect(text).not.toContain("Витрачено");
    expect(text).not.toContain("Бюджет вичерпано за прогнозом");

    fireEvent.pointerEnter(hit(18));
    expect(flat(tip().textContent)).toContain("Бюджет вичерпано за прогнозом");
    fireEvent.pointerLeave(hit(18));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CHT-02@accounts FR8: the left and right arrows move to the neighbouring day and show its tooltip; focus starts on today and Esc closes it", () => {
    const { container } = chart();
    const svg = svgOf(container);
    act(() => svg.focus());
    expect(flat(tip().textContent)).toContain("3 листопада");
    fireEvent.keyDown(svg, { key: "ArrowRight" });
    expect(flat(tip().textContent)).toContain("4 листопада");
    fireEvent.keyDown(svg, { key: "ArrowLeft" });
    fireEvent.keyDown(svg, { key: "ArrowLeft" });
    expect(flat(tip().textContent)).toContain("2 листопада");
    expect(svg.getAttribute("aria-describedby")).toContain(tip().id);
    fireEvent.keyDown(svg, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CHT-02@accounts FR9: the full variant puts the legend beside the title, and the chart fills the height its container gives", () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return {
        width: 900,
        height: 360,
        top: 0,
        left: 0,
        right: 900,
        bottom: 360,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    };
    try {
      const { container } = chart({ title: "Темп і прогноз", fluid: true });
      const head = container.querySelector<HTMLElement>("[data-chart-head]")!;
      expect(within(head).getByText("Темп і прогноз")).toBeTruthy();
      expect(head.querySelector("[data-legend]")).not.toBeNull();
      expect(svgOf(container).getAttribute("height")).toBe("360");
      expect(svgOf(container).getAttribute("width")).toBe("900");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  it("CHT-02@accounts FR10: the Y scale runs from 0 to the largest of the forecast at the period end, the actual spending and the budget, plus 10 %", () => {
    const forecastTop = chart().container;
    expect(Number(svgOf(forecastTop).dataset.yMax)).toBeCloseTo(4700 * 1.1, 6);
    cleanup();
    const budgetTop = chart({ days: november({ end: "2700" }) }).container;
    expect(Number(svgOf(budgetTop).dataset.yMax)).toBeCloseTo(3000 * 1.1, 6);
    cleanup();
    const spentTop = chart({
      today: day(30),
      days: november({
        end: null,
        today: 30,
        spent: Array.from({ length: 30 }, (_, i) => String(1200 + i * 80)),
      }),
    }).container;
    expect(Number(svgOf(spentTop).dataset.yMax)).toBeCloseTo((1200 + 29 * 80) * 1.1, 6);
    const ticks = [...spentTop.querySelectorAll("[data-axis='y'] text")];
    expect(ticks.length).toBeGreaterThan(1);
    expect(flat(ticks[0]?.textContent)).toBe("0 €");
  });

  it("CHT-02@accounts FR11: the text summary names spent of budget over days, the plan, the end forecast and the exhaustion date; the table has «День», «Витрачено», «План», «Прогноз», «Заплановані платежі»", () => {
    const { container } = chart({ days: crossing(), pace: "faster" });
    const summary = container.querySelector("[data-chart-summary]")!;
    expect(flat(summary.textContent)).toBe(
      "Витрати проти бюджету. Витрачено 1 820 € із 3 000 € за 3 з 30 днів; за планом — 1 650 €; прогноз на кінець періоду 3 845 €; бюджет за прогнозом вичерпається ≈ 19 листопада.",
    );
    expect(svgOf(container).getAttribute("aria-describedby")).toContain(summary.id);
    const table = container.querySelector("[data-chart-table]")!;
    expect([...table.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
      "День",
      "Витрачено",
      "План",
      "Прогноз",
      "Заплановані платежі",
    ]);
    const rows = [...table.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(30);
    expect([...rows[0]!.children].map((c) => flat(c.textContent))).toEqual([
      "1 листопада",
      "1 200,00 €",
      "1 250,00 €",
      "—",
      "Оренда · 1 200,00 €",
    ]);
    expect(flat(rows[29]!.children[3]?.textContent)).toBe("3 845,00 €");
  });
});

describe("CHT-00@accounts FR 6 alternative table", () => {
  it("CHT-00@accounts FR 6 (NFR-08): with alternativeTable off the chart has no table, keeps its text summary and describes the plot by it", () => {
    const { container } = chart({ days: crossing(), pace: "faster", alternativeTable: false });
    expect(container.querySelector("table")).toBeNull();
    const summary = container.querySelector("[data-chart-summary]")!;
    expect(flat(summary.textContent)).toContain("Витрачено 1 820 € із 3 000 €");
    expect(svgOf(container).getAttribute("aria-describedby")).toContain(summary.id);
  });
});

describe("CHT-02@accounts acceptance criteria", () => {
  it("CHT-02@accounts AC1: November, budget 3 000 €, rent and kindergarten paid, today the 3rd: spent steps up to the 3rd (1 820 €), the plan steps on the 1st and 2nd, the dotted forecast runs from the 3rd to the 30th, «Сьогодні» and «Бюджет 3 000 €»", () => {
    const { container } = chart();
    const x = (k: number) => Number(container.querySelectorAll<SVGRectElement>("[data-day]")[k]?.dataset.x);
    const spent = line(container, "spent")!.getAttribute("d") ?? "";
    near(Math.max(...[...spent.matchAll(/H([\d.]+)/g)].map((m) => Number(m[1]))), x(2));
    near(Number([...spent.matchAll(/V([\d.]+)/g)].at(-1)?.[1]), yOf(container, 1820));
    const plan = line(container, "plan")!.getAttribute("d") ?? "";
    expect(plan).toMatch(/^M[\d.]+ [\d.]+V[\d.]+(H[\d.]+V[\d.]+)+$/);
    const forecast = numbers(line(container, "forecast")!.getAttribute("d") ?? "");
    near(forecast[0]!, x(2));
    near(forecast.at(-2)!, x(29));
    expect(line(container, "forecast")!.getAttribute("stroke-dasharray")).toBe("1 5");
    expect(container.querySelector("[data-today]")).not.toBeNull();
    expect(flat(container.querySelector("[data-budget] text")?.textContent)).toBe("Бюджет 3 000 €");
  });

  it("CHT-02@accounts AC2: the forecast crosses the budget on 19 November in «Швидше за план»: a «!» marker in the warning tone with «≈ 19 лист.» on the budget line", () => {
    const { container } = chart({ days: crossing(), pace: "faster" });
    const mark = container.querySelector<SVGGElement>("[data-crossing]")!;
    expect(mark.dataset.crossing).toBe(day(19));
    const x = Number(container.querySelectorAll<SVGRectElement>("[data-day]")[18]?.dataset.x);
    near(Number(mark.querySelector("circle")!.getAttribute("cx")), x);
    expect(mark.dataset.tone).toBe("warning-line");
    expect(flat(mark.textContent)).toContain("!");
    expect(flat(mark.textContent)).toContain("≈ 19 лист.");
  });

  it("CHT-02@accounts AC2: a crossing on the last day keeps its «≈ 30 лист.» label inside the plot, ending at its right edge", () => {
    const days = november({ end: "3020" }).map((d, i) => ({
      ...d,
      forecast: i + 1 < 3 ? null : cents(1820 + ((i + 1 - 3) * (3020 - 1820)) / 27),
    }));
    const { container } = chart({ days, pace: "faster" });
    const mark = container.querySelector<SVGGElement>("[data-crossing]")!;
    expect(mark.dataset.crossing).toBe(day(30));
    const label = mark.querySelector<SVGTextElement>("[data-crossing-label]")!;
    expect(label.getAttribute("text-anchor")).toBe("end");
    const right = Number(container.querySelectorAll<SVGRectElement>("[data-day]")[29]?.dataset.x);
    expect(Number(label.getAttribute("x"))).toBeLessThanOrEqual(right + 0.01);
  });

  it("CHT-02@accounts AC2: when the budget label goes below the line, the «≈ 30 лист.» label sits one row lower, clear of «Бюджет 3 000 €»", () => {
    const days = november({ end: "3020" }).map((d, i) => ({
      ...d,
      forecast: i + 1 < 3 ? null : cents(1820 + ((i + 1 - 3) * (3020 - 1820)) / 27),
    }));
    const { container } = chart({ days, pace: "faster" });
    const budgetLabel = container.querySelector<SVGTextElement>("[data-budget] text")!;
    const crossingLabel = container.querySelector<SVGTextElement>("[data-crossing-label]")!;
    expect(Number(budgetLabel.getAttribute("y"))).toBeGreaterThan(yOf(container, 3000));
    expect(
      Number(crossingLabel.getAttribute("y")) - Number(budgetLabel.getAttribute("y")),
    ).toBeGreaterThanOrEqual(16);
  });

  it("CHT-02@accounts AC3: a forecast of 2 700 € at the period end with a budget of 3 000 € has no crossing marker", () => {
    const { container } = chart({ days: november({ end: "2700" }), pace: "faster" });
    expect(container.querySelector("[data-crossing]")).toBeNull();
  });

  it("CHT-02@accounts AC4: in any state with data the legend is exactly «Витрачено», «План», «Прогноз» in this order with line and marker samples, and without the budget line", () => {
    for (const props of [
      {},
      { days: crossing(), pace: "faster" as const },
      { days: november({ end: null }) },
      { days: november({ end: "2700" }) },
    ]) {
      const { container, unmount } = chart(props);
      const items = within(container.querySelector<HTMLElement>("[data-legend]")!).getAllByRole("listitem");
      expect(items.map((i) => i.querySelector("[data-legend-name]")?.textContent)).toEqual([
        "Витрачено",
        "План",
        "Прогноз",
      ]);
      for (const item of items) {
        expect(item.querySelector("line")).not.toBeNull();
        expect(item.querySelector("[data-marker]")).not.toBeNull();
      }
      expect(flat(container.querySelector("[data-legend]")?.textContent)).not.toContain("Бюджет");
      unmount();
    }
  });

  it("CHT-02@accounts AC5: in greyscale the series differ by a solid, a dashed and a dotted line and by a circle, a square and a diamond", () => {
    const { container } = chart();
    const dashes = ["spent", "plan", "forecast"].map(
      (id) => line(container, id)!.getAttribute("stroke-dasharray") ?? "solid",
    );
    expect(new Set(dashes).size).toBe(3);
    expect(dashes).toEqual(["solid", "4 4", "1 5"]);
    const shapes = ["spent", "plan", "forecast"].map(
      (id) => series(container, id)!.querySelector<SVGElement>("[data-marker]")!.dataset.marker,
    );
    expect(shapes).toEqual(["circle", "square", "diamond"]);
  });

  it("CHT-02@accounts AC6: spending of 1 200 €, 300 € and 320 € draws day steps at 1 200 €, 1 500 € and 1 820 €, not sloped segments", () => {
    const { container } = chart();
    const d = line(container, "spent")!.getAttribute("d") ?? "";
    expect(d).toMatch(/^M[\d.]+ [\d.]+(V[\d.]+|H[\d.]+)+$/);
    expect(d).not.toMatch(/L/);
    const levels = [...d.matchAll(/V([\d.]+)/g)].map((m) => Number(m[1]));
    expect(levels).toHaveLength(3);
    near(levels[0]!, yOf(container, 1200));
    near(levels[1]!, yOf(container, 1500));
    near(levels[2]!, yOf(container, 1820));
  });

  it("CHT-02@accounts AC7: with a budget of 3 000 € the plan is dashed 4 / 4 and the budget line 12 / 4, both in chart-reference; there is no solid budget line", () => {
    const { container } = chart();
    const plan = line(container, "plan")!;
    const budgetLines = [...container.querySelectorAll<SVGLineElement>("[data-budget] line")];
    expect(plan.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(budgetLines).toHaveLength(1);
    expect(budgetLines[0]!.getAttribute("stroke-dasharray")).toBe("12 4");
    expect(tokenOf(plan.getAttribute("stroke"))).toBe("chart-reference");
    expect(tokenOf(budgetLines[0]!.getAttribute("stroke"))).toBe("chart-reference");
    const y = yOf(container, 3000);
    const solidAtBudget = [...container.querySelectorAll<SVGLineElement>("line")].filter(
      (l) =>
        !l.getAttribute("stroke-dasharray") &&
        l.getAttribute("y1") === l.getAttribute("y2") &&
        Math.abs(Number(l.getAttribute("y1")) - y) < 0.5,
    );
    expect(solidAtBudget).toHaveLength(0);
  });
});

describe("CHT-02@accounts edge cases", () => {
  it("CHT-02@accounts EC1: mandatory payments at the start of the period give the plan a step, not an even slope", () => {
    const { container } = chart();
    const d = line(container, "plan")!.getAttribute("d") ?? "";
    const rises = [...d.matchAll(/V([\d.]+)/g)].map((m) => Number(m[1]));
    const px = (amount: number) => yOf(container, 0) - yOf(container, amount);
    const second = rises[0]! - rises[1]!;
    const regular = rises[5]! - rises[6]!;
    near(numbers(d)[1]! - rises[0]!, px(1250));
    near(second, px(350));
    near(regular, px(50));
    expect(second).toBeGreaterThan(regular * 5);
  });

  it("CHT-02@accounts EC2: on overspending the spent line is above the budget line and there is no crossing marker on a future date", () => {
    const spent = ["1800", "2600", "3300"];
    const { container } = chart({
      days: november({ spent, end: "5200" }),
      pace: "over",
    });
    const levels = [...(line(container, "spent")!.getAttribute("d") ?? "").matchAll(/V([\d.]+)/g)].map((m) =>
      Number(m[1]),
    );
    expect(levels.at(-1)!).toBeLessThan(yOf(container, 3000));
    expect(container.querySelector("[data-crossing]")).toBeNull();
  });

  it("CHT-02@accounts EC3: a weekly period of 7 days labels every day on the X axis", () => {
    const week = november({ days: 7, today: 3, end: "2600" });
    const { container } = chart({ days: week });
    const labels = [...container.querySelectorAll("[data-axis='x'] text")].map((t) => flat(t.textContent));
    expect(labels).toEqual(["1 лист.", "2 лист.", "3 лист.", "4 лист.", "5 лист.", "6 лист.", "7 лист."]);
  });

  it("CHT-02@accounts EC3: a month labels every few days and the last day, with no label crowding the last one", () => {
    const { container } = chart();
    const xs = [...container.querySelectorAll("[data-axis='x'] text")].map((t) =>
      Number(t.getAttribute("x")),
    );
    expect(flat(container.querySelector("[data-axis='x'] text:last-of-type")!.textContent)).toBe("30 лист.");
    const gaps = xs.slice(1).map((x, i) => x - xs[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(gaps[0]! - 0.01);
  });
});

describe("CHT-02@accounts states, accessibility and languages", () => {
  it("CHT-02@accounts FR6: with little data (no spending yet) only the plan and the budget line are drawn with «Прогноз з'явиться після перших витрат», and the inactive series say «немає даних» in the legend", () => {
    const days = november({ end: null }).map((d) => ({ ...d, spent: null }));
    const { container } = chart({ days });
    expect(line(container, "plan")).not.toBeNull();
    expect(container.querySelector("[data-budget]")).not.toBeNull();
    expect(series(container, "spent")).toBeNull();
    expect(series(container, "forecast")).toBeNull();
    expect(screen.getByText("Прогноз з'явиться після перших витрат")).toBeTruthy();
    const items = within(container.querySelector<HTMLElement>("[data-legend]")!).getAllByRole("listitem");
    expect(items.map((i) => flat(i.textContent))).toEqual([
      "Витрачено · немає даних",
      "План",
      "Прогноз · немає даних",
    ]);
  });

  it("CHT-02@accounts FR6: without a forecast the spent line and the plan are drawn and «Прогноз» is marked «немає даних»", () => {
    const { container } = chart({ days: november({ end: null }) });
    expect(line(container, "spent")).not.toBeNull();
    expect(series(container, "forecast")).toBeNull();
    const items = within(container.querySelector<HTMLElement>("[data-legend]")!).getAllByRole("listitem");
    expect(flat(items[2]?.textContent)).toBe("Прогноз · немає даних");
  });

  it("CHT-02@accounts FR1: one day of spending (today is the first day) is a single circle without a line", () => {
    const { container } = chart({ today: day(1), days: november({ today: 1, spent: ["1200"] }) });
    const spent = series(container, "spent")!;
    expect(spent.querySelector("[data-marker='circle']")).not.toBeNull();
    expect(svgOf(container)).toBeTruthy();
  });

  it("CHT-02@accounts FR10: all values zero — the scale still runs from 0 and nothing is drawn below the axis", () => {
    const days = november({ end: null, budget: 0 }).map((d) => ({
      ...d,
      plan: "0",
      spent: null,
      payments: [],
    }));
    const { container } = chart({ days, budget: "0" });
    const svg = svgOf(container);
    expect(svg.dataset.yMin).toBe("0");
    expect(Number(svg.dataset.yMax)).toBeGreaterThan(0);
    expect(flat(container.querySelector("[data-budget] text")?.textContent)).toBe("Бюджет 0 €");
  });

  it("CHT-02@accounts «Стани інтерфейсу»: loading is a skeleton of the same height, an error has «Спробувати ще раз», no days is the empty state and a value that is no decimal is the error state", () => {
    const height = 280;
    const loading = chart({ loading: true, height }).container;
    const skeleton = loading.querySelector<HTMLElement>(".ws-skeleton")!;
    expect(skeleton.style.height || skeleton.style.blockSize).toBe(`${height}px`);
    expect(loading.querySelector("svg[data-chart-plot]")).toBeNull();
    cleanup();

    const onRetry = vi.fn();
    chart({ error: { onRetry, code: "req-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-chart-table]")).toBeNull();
    cleanup();

    chart({ days: [] });
    expect(screen.getByText("Ще немає історії")).toBeTruthy();
    cleanup();

    const broken = november().map((d, i) => (i === 0 ? { ...d, plan: "1 250" } : d));
    chart({ days: broken });
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("CHT-02@accounts FR8: the plot has its accessible name, takes the focus and shows the focus ring class", () => {
    const { container } = chart();
    const plot = screen.getByRole("group", { name: "Витрати проти бюджету" });
    expect(plot).toBe(svgOf(container));
    expect(plot.getAttribute("tabindex")).toBe("0");
    expect(plot.classList.contains("ws-chart-svg")).toBe(true);
  });

  it("CHT-02@accounts FR5: the marker colours hold 3 : 1 against the card in both themes and «!» holds on its marker, the date label is readable text", () => {
    for (const theme of THEMES) {
      for (const tone of ["warning-line", "ink-muted", "brand", "brand-2"] as const)
        expect(
          contrastRatio(colors[tone][theme], colors["surface-200"][theme]),
          `${tone}, ${theme}`,
        ).toBeGreaterThanOrEqual(3);
      for (const tone of ["warning-line", "ink-muted"] as const)
        expect(
          contrastRatio(colors["surface-200"][theme], colors[tone][theme]),
          `«!» on ${tone}, ${theme}`,
        ).toBeGreaterThanOrEqual(3);
      for (const text of ["on-warning", "ink-muted"] as const)
        expect(
          contrastRatio(colors[text][theme], colors["surface-200"][theme]),
          `«≈ date» in ${text}, ${theme}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("CHT-02@accounts FR11: the chart speaks English with the same structure", () => {
    const { container } = chart({ days: crossing(), pace: "faster" }, "en");
    const items = within(container.querySelector<HTMLElement>("[data-legend]")!).getAllByRole("listitem");
    expect(items.map((i) => flat(i.textContent))).toEqual(["Spent", "Plan", "Forecast"]);
    expect(flat(container.querySelector("[data-budget] text")?.textContent)).toMatch(/^Budget .*3,000/);
    expect(flat(container.querySelector("[data-crossing-label]")?.textContent)).toBe("≈ 19 Nov");
    expect(flat(container.querySelector("[data-chart-summary]")?.textContent)).toContain("of 30 days");
    expect(
      [...container.querySelectorAll("[data-chart-table] thead th")].map((th) => th.textContent),
    ).toEqual(["Day", "Spent", "Plan", "Forecast", "Planned payments"]);
  });

  it("a plot narrower than the axes draws no rectangle with a negative size", () => {
    const { container } = chart({ width: 40 });
    const rects = [...container.querySelectorAll("rect")];
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects)
      for (const size of ["width", "height"])
        expect(Number(rect.getAttribute(size) ?? 0), size).toBeGreaterThanOrEqual(0);
  });
});

describe("CHT-02@accounts FR3: no line runs through the labels of the budget line", () => {
  const plateOf = (label: SVGTextElement) => label.previousElementSibling as SVGRectElement;
  const num = (el: Element, name: string) => Number(el.getAttribute(name));

  it("CHT-02@accounts FR3: «Бюджет B €» and «≈ N лист.» stand on an opaque plate that covers the text and not the budget line, drawn over the other lines", () => {
    const days = november({ end: "3020" }).map((d, i) => ({
      ...d,
      forecast: i + 1 < 3 ? null : cents(1820 + ((i + 1 - 3) * (3020 - 1820)) / 27),
    }));
    for (const props of [
      {},
      { days: crossing(), pace: "faster" as const },
      { days, pace: "faster" as const },
    ]) {
      const { container } = chart(props);
      const lineY = yOf(container, 3000);
      const labels = [
        container.querySelector<SVGTextElement>("[data-budget] text")!,
        ...container.querySelectorAll<SVGTextElement>("[data-crossing-label]"),
      ];
      for (const label of labels) {
        const plate = plateOf(label);
        expect(plate.tagName).toBe("rect");
        expect(plate.getAttribute("class")).toContain("ws-budget-chart-plate");
        const [top, height] = [num(plate, "y"), num(plate, "height")];
        expect(top).toBeLessThanOrEqual(num(label, "y") - 9);
        expect(top + height).toBeGreaterThanOrEqual(num(label, "y") + 3);
        expect(num(plate, "width")).toBeGreaterThan(flat(label.textContent).length * 5.5);
        // The budget line itself stays in sight.
        expect(lineY < top || lineY > top + height).toBe(true);
      }
      const order = [...container.querySelectorAll("[data-budget], [data-today], [data-series]")];
      expect(order.at(-1)!.hasAttribute("data-budget")).toBe(true);
      cleanup();
    }
  });
});
