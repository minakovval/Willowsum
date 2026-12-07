import { cleanup, render, screen, within } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { LineChart, type LineChartProps, type LineSeries } from "./LineChart.tsx";
import { THEMES, colors, type ColorTokenName } from "../tokens/color.ts";
import { contrastRatio } from "../tokens/contrast.ts";

/**
 * DS-17@PoC FR 1, FR 2, AC1 on `LineChart` (lead's decision 2026-12-03, docs/plans/poc-wave-3.md: no PoC screen shows a
 * forecast through the chart yet, so the items are checked on the component and its gallery case): the actual part of a
 * line is solid, the forecast part dashed (dotted 1 / 5 in `brand` with a diamond on the budget pace chart), and a
 * vertical «Сьогодні» marker separates them. Colours come from tokens only and hold in the light and the dark theme.
 */
const ui = (node: React.ReactNode, locale: Locale = "uk") =>
  render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
const months = (values: string[]) =>
  values.map((value, i) => ({
    date: new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10),
    value,
  }));
// January to August 2026; today is 30 April: four actual months and four forecast ones.
const saved: LineSeries = {
  id: "saved",
  name: "Зібрано",
  shape: "linear",
  points: months(["400", "650", "900", "1150", "1400", "1650", "1900", "2150"]),
};
const spent: LineSeries = {
  id: "spent",
  name: "Витрати",
  shape: "linear",
  points: months(["300", "500", "700", "950", "1200", "1400", "1650", "1900"]),
};
const chart = (props: Partial<LineChartProps> = {}, locale: Locale = "uk") =>
  ui(
    <LineChart
      label="Накопичення"
      currency="EUR"
      width={640}
      series={[saved, spent]}
      forecast={{ today: "2026-04-30" }}
      {...props}
    />,
    locale,
  );
const part = (container: HTMLElement, id: string, kind: "actual" | "forecast") =>
  container.querySelector<SVGPathElement>(`[data-series="${id}"] path[data-part="${kind}"]`);
const xs = (d: string) => [...d.matchAll(/[ML]([\d.]+)/g)].map((m) => Number(m[1]));
const TOKEN = /^var\(--ws-([a-z0-9-]+)\)$/;
const tokenOf = (value: string | null): ColorTokenName => {
  const name = TOKEN.exec(value ?? "")?.[1];
  expect(name, `«${value}» is a token`).toBeDefined();
  expect(colors).toHaveProperty(name!);
  return name as ColorTokenName;
};
const holds = (fg: ColorTokenName, bg: ColorTokenName, minimum: number) => {
  for (const theme of THEMES)
    expect(
      contrastRatio(colors[fg][theme], colors[bg][theme]),
      `${fg} on ${bg}, ${theme}`,
    ).toBeGreaterThanOrEqual(minimum);
};

/** The accessible description: the text of the elements `aria-describedby` names. */
const described = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .replace(/[\u00A0\u202F]/g, " ");

afterEach(() => cleanup());

describe("DS-17@PoC forecast on the chart", () => {
  it("DS-17@PoC FR 1: the actual part of every line is solid and the forecast part dashed, in token colours that hold in both themes", () => {
    const { container } = chart();
    for (const id of ["saved", "spent"]) {
      const actual = part(container, id, "actual")!;
      const forecast = part(container, id, "forecast")!;
      expect(actual, `${id}: actual part`).not.toBeNull();
      expect(forecast, `${id}: forecast part`).not.toBeNull();
      // Solid stays solid even for the second series, whose own CMP-42 style is dashed 7 / 5.
      expect(actual.getAttribute("stroke-dasharray")).toBeNull();
      expect(forecast.getAttribute("stroke-dasharray")).toBe("7 5");
      // The forecast continues the line from the last actual point: no gap and no overlap.
      expect(xs(forecast.getAttribute("d")!)[0]).toBe(xs(actual.getAttribute("d")!).at(-1));
      expect(xs(actual.getAttribute("d")!)).toHaveLength(4);
      expect(xs(forecast.getAttribute("d")!)).toHaveLength(5);
      const tone = tokenOf(actual.getAttribute("stroke"));
      expect(tokenOf(forecast.getAttribute("stroke"))).toBe(tone);
      holds(tone, "surface-200", 3);
    }
    // Without a forecast the chart keeps its CMP-42 styles: one path per series and no «Сьогодні».
    cleanup();
    const plain = ui(
      <LineChart label="Накопичення" currency="EUR" width={640} series={[saved, spent]} />,
    ).container;
    expect(plain.querySelectorAll("path[data-part]")).toHaveLength(0);
    expect(plain.querySelector(".ws-chart-today")).toBeNull();
  });

  it("DS-17@PoC FR 2: a vertical «Сьогодні» marker separates actual from forecast; on the budget pace chart the forecast is dotted 1 / 5 in brand with a diamond", () => {
    const { container } = chart();
    const marker = container.querySelector<SVGGElement>(".ws-chart-today")!;
    expect(marker).not.toBeNull();
    const line = marker.querySelector("line")!;
    expect(line.getAttribute("x1")).toBe(line.getAttribute("x2"));
    expect(Number(line.getAttribute("y2"))).toBeGreaterThan(Number(line.getAttribute("y1")));
    const x = Number(line.getAttribute("x1"));
    const actualEnd = xs(part(container, "saved", "actual")!.getAttribute("d")!).at(-1)!;
    const forecastNext = xs(part(container, "saved", "forecast")!.getAttribute("d")!)[1]!;
    expect(x).toBeGreaterThanOrEqual(actualEnd);
    expect(x).toBeLessThan(forecastNext);
    expect(marker.querySelector("text")!.textContent).toBe("Сьогодні");
    holds(tokenOf(line.getAttribute("stroke")), "surface-200", 3);
    holds("ink-muted", "surface-200", 4.5);

    cleanup();
    const plan: LineSeries = { ...spent, id: "plan", name: "План", plan: true };
    const pace = chart({
      series: [saved, plan],
      forecast: { today: "2026-04-30", style: "dotted" },
    }).container;
    // The plan curve beside it stays one dashed 4 / 4 line in chart-reference and is not split.
    const planLine = pace.querySelector('[data-series="plan"] path[stroke-linecap]')!;
    expect(planLine.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(planLine.getAttribute("stroke")).toBe("var(--ws-chart-reference)");
    expect(pace.querySelectorAll('[data-series="plan"] path[data-part]')).toHaveLength(0);
    const dotted = part(pace, "saved", "forecast")!;
    expect(dotted.getAttribute("stroke-dasharray")).toBe("1 5");
    expect(dotted.getAttribute("stroke")).toBe("var(--ws-brand)");
    holds("brand", "surface-200", 3);
    expect(part(pace, "saved", "actual")!.getAttribute("stroke-dasharray")).toBeNull();
    // The last forecast point carries a diamond in brand.
    const end = pace.querySelector<SVGPathElement>('[data-series="saved"] [data-marker="diamond"]')!;
    expect(end).not.toBeNull();
    expect(end.getAttribute("fill")).toBe("var(--ws-brand)");
    expect(pace.querySelector(".ws-chart-today")).not.toBeNull();
  });

  it("DS-17@PoC FR 1: a line never stays solid past «Сьогодні» — a series with no forecast ends at today, and a gap before its next forecast point is drawn as forecast", () => {
    const short: LineSeries = { ...spent, id: "short", points: spent.points.slice(0, 4) };
    const gap: LineSeries = { ...saved, id: "gap", points: [...saved.points.slice(0, 4), saved.points[7]!] };
    // `saved` keeps a point in every month, so May to July are steps on the axis where `gap` has no point.
    const { container } = chart({ series: [short, gap, saved] });
    const today = Number(container.querySelector(".ws-chart-today line")!.getAttribute("x1"));
    for (const p of container.querySelectorAll('[data-series] path[data-part="actual"]'))
      expect(Math.max(...xs(p.getAttribute("d")!))).toBeLessThanOrEqual(today);
    expect(part(container, "short", "forecast")).toBeNull();
    // The gap series: one dashed forecast from the April point (today) to the August one, with no break.
    const bridge = part(container, "gap", "forecast")!;
    expect(bridge.getAttribute("d")!.match(/M/g)).toHaveLength(1);
    expect(xs(bridge.getAttribute("d")!)[0]).toBe(
      xs(part(container, "gap", "actual")!.getAttribute("d")!).at(-1),
    );
    expect(xs(bridge.getAttribute("d")!)).toHaveLength(5);
    expect(bridge.getAttribute("stroke-dasharray")).toBe("7 5");
  });

  it("DS-17@PoC AC1: given a chart with a forecast, it shows «Сьогодні», a solid actual and a dashed forecast part, and says so in text for screen readers in uk and en", () => {
    const { container } = chart();
    const group = screen.getByRole("group", { name: "Накопичення" });
    expect(described(group)).toContain(
      "Суцільна лінія — фактичні дані, штрихова — прогноз після 30 квітня 2026",
    );
    expect(within(group).getByRole("img", { name: /^Сьогодні, 30\sквітня\s2026$/ })).toBeTruthy();
    expect(part(container, "saved", "actual")!.getAttribute("stroke-dasharray")).toBeNull();
    expect(part(container, "saved", "forecast")!.getAttribute("stroke-dasharray")).toBe("7 5");
    // The 1–3 line legend names the forecast with its dashed swatch, so the style is not the only sign.
    const legend = container.querySelector(".ws-chart-legend-item--forecast")!;
    expect(legend.textContent).toBe("Прогноз");
    expect(legend.querySelector("line")!.getAttribute("stroke-dasharray")).toBe("7 5");
    // The series' value in the legend is the one on today (April), not the end of the forecast (August).
    const first = container.querySelector(".ws-chart-legend-item")!;
    expect(first.textContent!.replace(/[\u00A0\u202F]/g, " ")).toContain("1 150,00 €");

    cleanup();
    chart({ forecast: { today: "2026-04-30", style: "dotted" } });
    expect(described(screen.getByRole("group", { name: "Накопичення" }))).toContain(
      "Суцільна лінія — фактичні дані, крапкова — прогноз після 30 квітня 2026",
    );

    cleanup();
    chart({}, "en");
    const en = screen.getByRole("group", { name: "Накопичення" });
    expect(described(en)).toContain("Solid line: actual data; dashed: forecast after 30 April 2026");
    expect(within(en).getByRole("img", { name: /^Today, 30\sApril\s2026$/ })).toBeTruthy();
  });

  it("DS-17@PoC FR 2: `forecast.legend: false` leaves out the legend's «Прогноз» entry for a chart whose forecast is a named series", () => {
    const { container } = chart({ forecast: { today: "2026-04-30", legend: false } });
    expect(container.querySelector(".ws-chart-legend-item--forecast")).toBeNull();
    expect(container.querySelector(".ws-chart-today")).not.toBeNull();
    cleanup();
    expect(chart().container.querySelector(".ws-chart-legend-item--forecast")).not.toBeNull();
  });
});
