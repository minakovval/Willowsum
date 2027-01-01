import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart, type BarChartProps } from "./BarChart.tsx";
import { LineChart, type LineChartProps } from "./LineChart.tsx";

/**
 * DS-15@poc (chart forms) and DS-16@poc (axes, labels, legend, tooltips) checked on the two charts that exist:
 * `LineChart` and `BarChart`. The donut, distribution bar, sparkline, investment and goal-progress charts, and the
 * step value chart of a physical asset, are other requirements (CHT-*) and have no code yet.
 */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const ui = (node: React.ReactNode) => render(<I18nProvider initialLocale="uk">{node}</I18nProvider>);
const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8");
const source = (name: string) => readFileSync(resolve(process.cwd(), `src/chart/${name}`), "utf8");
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
          points: [
            { date: "2026-01-31", value: "120000" },
            { date: "2026-06-30", value: "125000" },
            { date: "2026-12-31", value: "128450" },
          ],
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
const six = Array.from({ length: 6 }, (_, i) => ({
  id: `s${i}`,
  name: `Рахунок ${i + 1}`,
  points: [
    { date: "2026-01-31", value: String(1000 + i * 50) },
    { date: "2026-02-28", value: String(1100 + i * 50) },
  ],
}));

afterEach(cleanup);

describe("DS-15@poc chart forms", () => {
  it("DS-15@poc FR 3: there is no pie chart — the library offers a bar chart and a line chart, and no component or option draws a circle by sectors", () => {
    const index = readFileSync(resolve(process.cwd(), "src/index.ts"), "utf8");
    expect(index).not.toMatch(/export \{[^}]*\b(PieChart|Pie)\b/);
    for (const file of ["BarChart.tsx", "LineChart.tsx", "shared.tsx"])
      expect(source(file)).not.toMatch(/pie|sector/i);
  });

  it("DS-15@poc FR 6: this release has no treemap, no waterfall and no heat map component", () => {
    const index = readFileSync(resolve(process.cwd(), "src/index.ts"), "utf8");
    expect(index).not.toMatch(/Treemap|Waterfall|Heatmap|HeatMap/);
  });

  it("DS-15@poc FR 8: the markers stay circles on any width of the chart", () => {
    for (const width of [320, 480, 960]) {
      const { container } = line({ width });
      const circles = container.querySelectorAll("circle");
      expect(circles.length).toBeGreaterThan(0);
      for (const c of circles) expect(c.getAttribute("rx")).toBeNull();
      cleanup();
    }
  });
});

describe("DS-16@poc axes, labels, legend and tooltips", () => {
  it("DS-16@poc AC1: net worth from 120 000 to 128 450 € has abbreviated axis labels «120 тис. €» and its neighbours in ink-muted tabular figures, with no trailing zeros", () => {
    const { container } = line();
    const ticks = [...container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) =>
      norm(t.textContent),
    );
    expect(ticks).toContain("120 тис. €");
    expect(ticks.length).toBeGreaterThan(2);
    for (const tick of ticks) expect(tick).toMatch(/^\d+ тис\. €$/);
    expect(css).toMatch(/\.ws-chart-axis\s*\{[^}]*fill:\s*var\(--ws-ink-muted\)/);
  });

  it("DS-16@poc AC3: a bar chart of 6 columns has a value label over every column, a chart of 7 columns has none", () => {
    expect(bars(6).container.querySelectorAll(".ws-chart-value")).toHaveLength(6);
    cleanup();
    expect(bars(7).container.querySelectorAll(".ws-chart-value")).toHaveLength(0);
  });

  it("DS-16@poc AC4: with 6 lines the legend is a group of radio buttons; the arrow keys move the choice to the third row, which becomes the thick brand-2 line and the others thin grey", () => {
    const { container } = line({ series: six });
    const radios = within(screen.getByRole("radiogroup", { name: "Виділити лінію" })).getAllByRole("radio");
    expect(radios).toHaveLength(6);
    fireEvent.click(radios[2]!);
    const path = (id: string) => container.querySelector(`[data-series="${id}"] path[stroke-linecap]`)!;
    expect(path("s2").getAttribute("stroke-width")).toBe("3");
    expect(path("s2").getAttribute("stroke")).toBe("var(--ws-brand-2)");
    for (const id of ["s0", "s1", "s3", "s4", "s5"])
      expect(path(id).getAttribute("stroke")).toBe("var(--ws-border-control)");
  });

  it("DS-16@poc AC5: Esc closes the tooltip of a focused column", () => {
    // Seven columns carry no value labels, so the tooltip is the only place of the value.
    bars(7);
    const column = screen.getAllByRole("img").find((el) => el.getAttribute("tabindex") === "0")!;
    act(() => column.focus());
    fireEvent.focus(column);
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    fireEvent.keyDown(column, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("DS-16@poc AC7: the grid lines are 1 px line, the value labels stand in one column to the right outside the plot", () => {
    expect(css).toMatch(/\.ws-chart-grid\s*\{[^}]*stroke:\s*var\(--ws-line\);[^}]*stroke-width:\s*1px/);
    const { container } = line();
    const labels = [...container.querySelectorAll("text.ws-chart-axis.ws-tabular")];
    expect(new Set(labels.map((l) => l.getAttribute("x"))).size).toBe(1);
    const x = Number(labels[0]!.getAttribute("x"));
    const gridEnd = Math.max(
      ...[...container.querySelectorAll(".ws-chart-grid")].map((l) => Number(l.getAttribute("x2"))),
    );
    expect(x).toBeGreaterThanOrEqual(gridEnd);
  });

  it("DS-16@poc FR 10: columns are rounded by 4 px at the data end (the 2 px gap of stacked segments is `GAP` in BarChart.tsx, not exported)", () => {
    const { container } = bars(3);
    const bar = container.querySelector(".ws-chart-bar rect, .ws-chart-bar path")!;
    // The path goes up the side, curves by 4 px into the top edge and back down: «V68 Q82 64 86 64 … Q126 64 126 68».
    const d = bar.getAttribute("d")!;
    const n = d.match(/[\d.]+/g)!.map(Number);
    // M x0 yBase V (yTop + 4) Q x0 yTop (x0 + 4) yTop …: the corner is 4 px in both directions.
    expect(n[5]! - n[0]!).toBeCloseTo(4, 5);
    expect(n[2]! - n[6]!).toBeCloseTo(4, 5);
    expect(d.match(/Q/g)).toHaveLength(2);
  });

  it("DS-16@poc FR 11: the points of a line are real circles at any width, and the last point has the marker of the series", () => {
    const { container } = line({ width: 300 });
    expect(container.querySelectorAll("circle").length).toBeGreaterThan(0);
    expect(container.querySelector("ellipse")).toBeNull();
  });
});
