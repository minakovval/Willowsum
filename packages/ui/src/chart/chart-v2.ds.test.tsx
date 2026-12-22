import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart, type BarChartProps } from "./BarChart.tsx";
import { LineChart } from "./LineChart.tsx";
import { SpendingVsBudgetChart, type SpendingDay } from "./SpendingVsBudgetChart.tsx";

/**
 * Release ds, row C6 part 2 (board DS15): the markup design v2 draws the bar and the budget charts from, and the
 * line-chart items of DS-16@ds and DS-07@ds. The rules that draw it are checked in `chart-v2.ds.css.test.ts`.
 */
afterEach(cleanup);

const inUk = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);

const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}-28`);
const line = (id: string, base: number) => ({
  id,
  name: id,
  points: months.map((date, i) => ({ date, value: String(base + i * 100) })),
});
const lines = (count: number) =>
  inUk(
    <LineChart
      label="Залишки"
      series={Array.from({ length: count }, (_, i) => line(`Рахунок ${i + 1}`, 1000 + i * 500))}
      currency="EUR"
      width={640}
      area
    />,
  );
const drawn = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-series] path.ws-chart-line")].map((p) => ({
    tone: p.getAttribute("data-tone"),
    weight: p.getAttribute("data-weight"),
    width: p.getAttribute("stroke-width"),
    dash: p.getAttribute("stroke-dasharray"),
  }));

describe("DS-16@ds FR11, AC10, AC11: the line of one series and its points", () => {
  it("DS-16@ds AC10: 12 months, no pointer and no focus — the line, its area and the last marker, no step points", () => {
    const { container } = lines(1);
    expect(drawn(container)).toMatchObject([{ tone: "brand-2", weight: "line" }]);
    expect(container.querySelector("path.ws-chart-area")).not.toBeNull();
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
  });

  it("DS-16@ds AC11: focus on March draws the March point and its tooltip; leaving removes the point, not the last marker", () => {
    const { container } = lines(1);
    const group = screen.getByRole("group", { name: "Залишки" });
    fireEvent.focus(group);
    for (let i = 0; i < 11; i++) fireEvent.keyDown(group, { key: "ArrowLeft" });
    for (let i = 0; i < 2; i++) fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(container.querySelectorAll("circle.ws-chart-marker-v2")).toHaveLength(1);
    expect(screen.getByRole("tooltip").textContent).toMatch(/берез|бер\./);
    fireEvent.blur(group);
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
  });
});

describe("DS-07@ds AC3, AC4: the line styles", () => {
  it("DS-07@ds AC3: 3 series — solid with a circle, dashed with a square, dotted with a diamond, all at `chart-line`", () => {
    const { container } = lines(3);
    const bySeries = drawn(container);
    expect(bySeries.map((s) => [s.tone, s.dash, s.weight])).toEqual([
      ["ink-muted", "7 5", "line"],
      ["brand", "1 5", "line"],
      // The first series is drawn last, over the others.
      ["brand-2", null, "line"],
    ]);
    expect(
      [...container.querySelectorAll(".ws-chart-marker-last")].map((m) => m.getAttribute("data-marker")),
    ).toEqual(["square", "diamond", "circle"]);
  });

  it("DS-07@ds AC4: 6 series — the first is 3 px with the last marker, the rest thin border-control; the legend moves it", () => {
    const { container } = lines(6);
    const check = (highlighted: string) => {
      const all = drawn(container);
      // The highlighted line is drawn last, over the others.
      expect(all.at(-1)).toMatchObject({ tone: "brand-2", width: "3", weight: null });
      expect(all.slice(0, -1).map((s) => [s.tone, s.width])).toEqual(
        Array(5).fill(["border-control", "1.5"]),
      );
      const marked = [...container.querySelectorAll(".ws-chart-marker-last")];
      expect(marked).toHaveLength(1);
      expect(marked[0]!.closest("[data-series]")!.getAttribute("data-series")).toBe(highlighted);
    };
    check("Рахунок 1");
    fireEvent.click(screen.getAllByRole("radio")[2]!);
    check("Рахунок 3");
  });
});

const bars = (props: Partial<BarChartProps> = {}) =>
  inUk(
    <BarChart
      label="Витрати проти плану"
      categories={[
        { id: "a", label: "Житло" },
        { id: "b", label: "Дім" },
      ]}
      series={[{ id: "spent", name: "Витрачено", values: ["900", "100"], tone: "brand-2" }]}
      lines={[{ id: "limit", name: "Ліміт", values: ["600", "400"], dash: [4, 4], step: true }]}
      currency="EUR"
      width={480}
      {...props}
    />,
  );

describe("DS-16@ds FR11: the bar chart with a limit (board DS15)", () => {
  it("DS-16@ds FR11: a dashed stepped line has a cap over each column next to its v1 path, and no v2 markers", () => {
    const { container } = bars();
    const caps = container.querySelector("path.ws-chart-caps")!;
    expect(caps.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(caps.getAttribute("d")!.match(/M/g)).toHaveLength(2);
    expect(container.querySelector("path.ws-chart-step-path")).not.toBeNull();
    expect(container.querySelectorAll(".ws-chart-marker-minor")).toHaveLength(2);
    expect(container.querySelector(".ws-chart-marker-last")).toBeNull();
  });

  it("DS-16@ds FR11: a value label lifts above a cap that stands higher than its column, never below it", () => {
    const { container } = bars();
    const labels = [...container.querySelectorAll<SVGTextElement>("text.ws-chart-value")];
    const lift = (i: number) => labels[i]!.style.getPropertyValue("--ws-chart-cap-lift");
    // The first column (900) is above its limit (600): no lift. The second (100) is below its limit (400).
    expect(lift(0)).toBe("");
    expect(Number.parseFloat(lift(1))).toBeLessThan(0);
  });

  it("DS-16@ds FR11: a solid line is `chart-line` wide, has the last marker and a point only at the focused column", () => {
    const { container } = bars({
      lines: [{ id: "income", name: "Дохід", values: ["700", "800"], tone: "brand" }],
    });
    expect(container.querySelector("path.ws-chart-line")!.getAttribute("data-weight")).toBe("line");
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
    expect(container.querySelectorAll(".ws-chart-marker-minor")).toHaveLength(1);
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
    fireEvent.focus(container.querySelector(".ws-chart-bar")!);
    expect(container.querySelectorAll("circle.ws-chart-marker-point.ws-chart-marker-v2")).toHaveLength(1);
  });

  it("DS-16@ds FR11: a value of a solid line with no neighbour keeps its marker, or it would not be seen at all", () => {
    const { container } = bars({
      categories: ["a", "b", "c", "d", "e"].map((id) => ({ id, label: id })),
      series: [],
      lines: [{ id: "rate", name: "Норма", values: ["50", null, "47", "48", "55"], tone: "brand-2" }],
    });
    // The first value stands alone; the 3rd and 4th are on a segment; the last is the last marker.
    expect(container.querySelectorAll(".ws-chart-marker-alone")).toHaveLength(1);
    expect(container.querySelectorAll(".ws-chart-marker-minor")).toHaveLength(2);
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
  });

  it("DS-16@ds FR11: the legend item of a capped line is marked, so that v2 draws its swatch without a marker", () => {
    const { container } = bars();
    expect(container.querySelectorAll(".ws-chart-legend-item[data-capped]")).toHaveLength(1);
    expect(container.querySelector("[data-capped]")!.textContent).toContain("Ліміт");
  });
});

const days: SpendingDay[] = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-11-${String(i + 1).padStart(2, "0")}`,
  plan: String(1200 + i * 60),
  spent: ["1200", "1500", "1820"][i] ?? null,
  forecast: i >= 2 ? String(1820 + (i - 2) * 100) : null,
}));

describe("CHT-02@ds FR2, AC8: «Витрачено» in design v2", () => {
  const budgetChart = () =>
    inUk(
      <SpendingVsBudgetChart
        label="Витрати проти бюджету"
        currency="EUR"
        budget="3000"
        today="2026-11-03"
        days={days}
      />,
    );

  it("CHT-02@ds AC8, FR2: nothing hovered or focused — a `chart-line` line with `chart-area` and the marker of today only", () => {
    const { container } = budgetChart();
    const spent = container.querySelector('[data-series="spent"]')!;
    const path = spent.querySelector("path[data-line]")!;
    expect([path.getAttribute("data-tone"), path.getAttribute("data-weight")]).toEqual(["brand-2", "line"]);
    const area = spent.querySelector<SVGPathElement>("path.ws-chart-area")!;
    expect(area.style.getPropertyValue("--ws-chart-area-fill")).toMatch(/^url\(#ws-chart-area-/);
    expect([...spent.querySelectorAll("stop")].map((s) => (s as SVGStopElement).style.stopOpacity)).toEqual([
      "var(--ws-chart-area-top)",
      "var(--ws-chart-area-bottom)",
    ]);
    const marks = spent.querySelectorAll(".ws-chart-marker-last");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.getAttribute("data-marker")).toBe("circle");
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
  });

  it("CHT-02@ds FR7: on today the forecast draws no point of its own over the marker of today", () => {
    const { container } = budgetChart();
    fireEvent.focus(screen.getByRole("group", { name: "Витрати проти бюджету" }));
    expect(screen.getByRole("tooltip").textContent).toContain("3 листопада");
    expect(container.querySelectorAll('circle.ws-chart-marker-v2[data-tone="brand"]')).toHaveLength(0);
    expect(container.querySelectorAll('circle.ws-chart-marker-v2[data-tone="brand-2"]')).toHaveLength(1);
  });

  it("CHT-02@ds AC8, FR7, FR8: the keyboard on the 2nd draws the point of the 2nd and its tooltip", () => {
    const { container } = budgetChart();
    const group = screen.getByRole("group", { name: "Витрати проти бюджету" });
    fireEvent.focus(group);
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip").textContent).toContain("2 листопада");
    // The points of the 2nd: «Витрачено» and «План»; the forecast starts on the 3rd.
    expect(container.querySelectorAll("circle.ws-chart-marker-v2")).toHaveLength(2);
    expect(container.querySelectorAll('circle.ws-chart-marker-v2[data-tone="brand-2"]')).toHaveLength(1);
  });
});
