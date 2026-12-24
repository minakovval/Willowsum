import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart, type BarChartProps } from "./BarChart.tsx";
import { LineChart, type LineChartProps } from "./LineChart.tsx";
import { goalProgressColour } from "./math.ts";

/** DS-16@poc FR 1 (one value axis with labels), FR 3 (value labels up to 6 columns), FR 15 (the goal line and its colour). */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const ui = (node: React.ReactNode) => render(<I18nProvider initialLocale="uk">{node}</I18nProvider>);
const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

const months = ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"];
const line = (props: Partial<LineChartProps> = {}) =>
  ui(
    <LineChart
      label="Net worth"
      currency="EUR"
      width={520}
      series={[
        {
          id: "nw",
          name: "Net worth",
          points: months.map((date, i) => ({ date, value: String(120000 + i * 1500) })),
        },
      ]}
      {...props}
    />,
  );
const bars = (n: number, props: Partial<BarChartProps> = {}) =>
  ui(
    <BarChart
      label="Витрати"
      currency="EUR"
      width={640}
      categories={Array.from({ length: n }, (_, i) => ({
        id: `c${i}`,
        label: `к${i}`,
        full: `категорія ${i}`,
      }))}
      series={[{ id: "s", name: "Витрати", values: Array.from({ length: n }, (_, i) => String(100 + i)) }]}
      {...props}
    />,
  );
const stacked = (n: number) =>
  bars(n, {
    mode: "stacked",
    series: [
      { id: "a", name: "Їжа", values: Array.from({ length: n }, () => "10") },
      { id: "b", name: "Дім", values: Array.from({ length: n }, () => "20") },
    ],
  });
const axisTexts = (c: HTMLElement) => [...c.querySelectorAll("text.ws-chart-axis.ws-tabular")];

afterEach(cleanup);

describe("DS-16@poc FR 1: one value axis with labels", () => {
  it("DS-16@poc FR 1: a line chart has one value axis — one column of labels right of the plot, a grid line at every label", () => {
    const { container } = line();
    const labels = axisTexts(container);
    expect(labels.length).toBeGreaterThan(2);
    expect(new Set(labels.map((l) => l.getAttribute("x"))).size).toBe(1);
    const plotEnd = Math.max(
      ...[...container.querySelectorAll(".ws-chart-grid")].map((g) => Number(g.getAttribute("x2"))),
    );
    expect(Number(labels[0]!.getAttribute("x"))).toBeGreaterThan(plotEnd);
    expect(container.querySelectorAll(".ws-chart-grid")).toHaveLength(labels.length);
    const ys = labels.map((l) => Number(l.getAttribute("y")));
    expect(new Set(ys).size).toBe(ys.length);
  });

  it("DS-16@poc FR 1: a bar chart has the same single value axis on the right, and no axis label in the plot", () => {
    const { container } = bars(4);
    const labels = axisTexts(container);
    expect(labels.length).toBeGreaterThan(2);
    expect(new Set(labels.map((l) => l.getAttribute("x"))).size).toBe(1);
    const plotEnd = Math.max(
      ...[...container.querySelectorAll(".ws-chart-grid")].map((g) => Number(g.getAttribute("x2"))),
    );
    expect(Number(labels[0]!.getAttribute("x"))).toBeGreaterThan(plotEnd);
  });

  it("DS-16@poc FR 1: the axis labels are ink-muted, 12/16 px, tabular figures; the grid is 1 px line", () => {
    const axis = rule(".ws-chart-axis");
    expect(axis).toMatch(/fill:\s*var\(--ws-ink-muted\)/);
    expect(axis).toMatch(/font-size:\s*0\.75rem/);
    const base = readFileSync(resolve(process.cwd(), "src/styles/base.css"), "utf8");
    expect(base).toMatch(/\.ws-tabular\s*\{[^}]*tabular-nums/);
    expect(rule(".ws-chart-grid")).toMatch(/stroke:\s*var\(--ws-line\)[^}]*stroke-width:\s*1px/s);
    expect(norm(axisTexts(line().container)[0]!.getAttribute("class"))).toContain("ws-tabular");
  });

  it("DS-16@poc FR 1: the time labels stand under the plot, centred, one per month point in time order", () => {
    const { container } = line();
    const time = [...container.querySelectorAll("text.ws-chart-axis:not(.ws-tabular)")];
    expect(time.length).toBeGreaterThanOrEqual(3);
    for (const t of time) expect(t.getAttribute("text-anchor")).toBe("middle");
    const xs = time.map((t) => Number(t.getAttribute("x")));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(xs.length);
    const gridBottom = Math.max(
      ...[...container.querySelectorAll(".ws-chart-grid")].map((g) => Number(g.getAttribute("y1"))),
    );
    for (const t of time) expect(Number(t.getAttribute("y"))).toBeGreaterThan(gridBottom);
  });

  it("DS-16@poc FR 1: the zero line (1.5 px ink-muted) is drawn only when there are negative values", () => {
    expect(rule(".ws-chart-zero")).toMatch(/stroke:\s*var\(--ws-ink-muted\)[^}]*stroke-width:\s*1\.5px/s);
    expect(bars(3).container.querySelector(".ws-chart-zero")).toBeNull();
    cleanup();
    const neg = bars(3, { series: [{ id: "s", name: "Зміна", values: ["50", "-30", "20"] }] });
    expect(neg.container.querySelectorAll(".ws-chart-zero")).toHaveLength(1);
  });
});

describe("DS-16@poc FR 3: value labels up to 6 columns", () => {
  it("DS-16@poc FR 3: a simple bar chart shows a value label over each of up to 6 columns, none from 7", () => {
    for (const n of [1, 5, 6]) {
      expect(bars(n).container.querySelectorAll(".ws-chart-value")).toHaveLength(n);
      cleanup();
    }
    for (const n of [7, 12]) {
      expect(bars(n).container.querySelectorAll(".ws-chart-value")).toHaveLength(0);
      cleanup();
    }
  });

  it("DS-16@poc FR 3: a stacked chart of 6 columns has the total of the stack at its end, of 7 none", () => {
    const six = stacked(6).container;
    const totals = [...six.querySelectorAll(".ws-chart-value")];
    expect(totals).toHaveLength(6);
    for (const t of totals) expect(norm(t.textContent)).toBe("30,00 €");
    expect(six.querySelectorAll(".ws-chart-bar")).toHaveLength(12);
    // The total stands over the stack, above the category labels.
    const labelY = Number(six.querySelector("text.ws-chart-axis:not(.ws-tabular)")!.getAttribute("y"));
    for (const t of totals) expect(Number(t.getAttribute("y"))).toBeLessThan(labelY);
    cleanup();
    expect(stacked(7).container.querySelectorAll(".ws-chart-value")).toHaveLength(0);
  });

  it("DS-16@poc FR 3: 7 columns show value labels only when switched on explicitly", () => {
    expect(bars(7, { showValues: true }).container.querySelectorAll(".ws-chart-value")).toHaveLength(7);
  });
});

describe("DS-16@poc FR 15: the goal line and the progress line", () => {
  const goal = (collected: string, target = "5000") =>
    line({
      series: [
        {
          id: "g",
          name: "Зібрано",
          points: [
            { date: "2026-01-31", value: "100" },
            { date: "2026-06-30", value: collected },
          ],
        },
      ],
      target: { value: target, label: "Ціль 5 000 €" },
    });
  const progress = (c: HTMLElement) =>
    c.querySelector('[data-series="g"] path[stroke-linecap]')!.getAttribute("stroke");

  it("DS-16@poc FR 15: the target is a dashed chart-reference line with its label", () => {
    const { container } = goal("1000");
    const ref = container.querySelector("line[stroke='var(--ws-chart-reference)']")!;
    expect(ref.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(container.querySelector(".ws-chart-target")!.textContent).toBe("Ціль 5 000 €");
    expect(line().container.querySelector(".ws-chart-target")).toBeNull();
  });

  it("DS-16@poc FR 15: the progress line takes the goal-scale colour at the fill percent; an achieved goal is goal-100", () => {
    expect(progress(goal("0").container)).toBe("var(--ws-goal-0)");
    cleanup();
    expect(progress(goal("2750").container)).toBe("var(--ws-goal-55)");
    cleanup();
    expect(progress(goal("4000").container)).toBe("var(--ws-goal-80)");
    cleanup();
    expect(progress(goal("5000").container)).toBe("var(--ws-goal-100)");
    cleanup();
    expect(progress(goal("7000").container)).toBe("var(--ws-goal-100)");
    cleanup();
    // Between two stops: a mix of the neighbours, never the series' default brand-2.
    expect(progress(goal("1800").container)).toMatch(/^color-mix\(.*goal-55.*goal-25/);
  });

  it("DS-16@poc FR 15: without a target the line keeps its series colour", () => {
    expect(
      line().container.querySelector('[data-series="nw"] path[stroke-linecap]')!.getAttribute("stroke"),
    ).toBe("var(--ws-brand-2)");
  });

  it("DS-16@poc FR 15: goalProgressColour is the scale point of the percent, clamped to 0…100", () => {
    expect(goalProgressColour(-5)).toBe("var(--ws-goal-0)");
    expect(goalProgressColour(25)).toBe("var(--ws-goal-25)");
    expect(goalProgressColour(80)).toBe("var(--ws-goal-80)");
    expect(goalProgressColour(180)).toBe("var(--ws-goal-100)");
  });
});

describe("DS-16@poc FR 3: value labels never overlap or leave the chart", () => {
  const amounts = (width: number, value: string) =>
    bars(6, { width, series: [{ id: "s", name: "Витрати", values: Array.from({ length: 6 }, () => value) }] })
      .container;
  const texts = (c: HTMLElement) =>
    [...c.querySelectorAll(".ws-chart-value")].map((t) => norm(t.textContent));
  const barName = (c: HTMLElement) => norm(c.querySelector(".ws-chart-bar")?.getAttribute("aria-label"));

  it("DS-16@poc AC8: labels that fit keep the currency sign", () => {
    expect(texts(amounts(900, "1234"))).toHaveLength(6);
    for (const t of texts(document.body)) expect(t).toContain("€");
  });

  it("DS-16@poc AC8: when the labels with the currency do not fit, all are shown without the sign", () => {
    const c = amounts(430, "1234");
    expect(texts(c)).toHaveLength(6);
    for (const t of texts(c)) expect(t).not.toContain("€");
    expect(norm(c.textContent)).toContain("1 234,00 €");
    expect(barName(c)).toContain("1 234,00 €");
  });

  it("DS-16@poc AC8: when they do not fit even without the sign, none is shown and the columns keep the full amount", () => {
    const c = amounts(260, "1234");
    expect(texts(c)).toHaveLength(0);
    expect(barName(c)).toContain("1 234,00 €");
  });
});
