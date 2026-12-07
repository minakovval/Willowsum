import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart, type BarChartProps } from "./BarChart.tsx";
import { LineChart, type LineSeries } from "./LineChart.tsx";

/**
 * DS-16@PoC AC2, FR 5, FR 7, EC1 and DS-07@PoC EC1 on the two charts that exist (`BarChart`, `LineChart`): the
 * tooltip of an abbreviated value label, the legend for 1–3 and for 4+ lines, the compact tooltip on hover and on
 * keyboard focus, a long series name in the legend, and the empty segment of a stacked column.
 */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const ui = (node: React.ReactNode) => render(<I18nProvider initialLocale="uk">{node}</I18nProvider>);
const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8");
const tip = () => screen.queryByRole("tooltip");
const months = ["січ.", "лют.", "бер."].map((label, i) => ({
  id: `m${i}`,
  label,
  full: ["січень 2026", "лютий 2026", "березень 2026"][i]!,
}));
const bar = (props: Partial<BarChartProps> = {}) =>
  ui(
    <BarChart
      label="Витрати"
      currency="EUR"
      width={640}
      categories={months}
      series={[{ id: "s", name: "Витрати", values: ["128450", "640", "720"] }]}
      {...props}
    />,
  );
const lineSeries = (n: number, name = (i: number) => `Рахунок ${i + 1}`): LineSeries[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    name: name(i),
    points: [
      { date: "2026-01-31", value: String(1000 + i * 50) },
      { date: "2026-02-28", value: String(1100 + i * 50) },
    ],
  }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DS-16@PoC legend and tooltips", () => {
  it("DS-16@PoC AC2: the abbreviated label «128,5 тис.» shows «128 450,00 €» in a tooltip on hover and on keyboard focus, and Esc closes it", () => {
    const { container } = bar();
    const label = [...container.querySelectorAll<SVGTextElement>("text.ws-chart-value")].find((t) =>
      norm(t.textContent).startsWith("128,5 тис."),
    )!;
    expect(label).toBeDefined();
    // Only the abbreviated label takes the focus and carries the dotted underline; «640,00 €» does not.
    expect(label.getAttribute("tabindex")).toBe("0");
    expect(label.classList.contains("ws-chart-value--short")).toBe(true);
    const plain = [...container.querySelectorAll("text.ws-chart-value")].find((t) =>
      norm(t.textContent).startsWith("640"),
    )!;
    expect(plain.hasAttribute("tabindex")).toBe(false);
    expect(css).toMatch(/\.ws-chart-value--short\s*\{[^}]*text-decoration:[^}]*dotted/);

    fireEvent.pointerEnter(label);
    expect(norm(tip()?.textContent)).toContain("128 450,00 €");
    fireEvent.pointerLeave(label);
    expect(tip()).toBeNull();

    act(() => label.focus());
    fireEvent.focus(label);
    expect(norm(tip()?.textContent)).toContain("128 450,00 €");
    expect(label.getAttribute("aria-describedby")).toBe(tip()!.id);
    fireEvent.keyDown(label, { key: "Escape" });
    expect(tip()).toBeNull();
  });

  it("DS-16@PoC FR 5: the legend names every series; with 1–3 lines it shows the last value of each, with 4 and more it is a list of buttons with the first line chosen by default", () => {
    const three = ui(<LineChart label="Залишки" currency="EUR" width={520} series={lineSeries(3)} />);
    const items = three.container.querySelectorAll(".ws-chart-legend-item");
    expect(items).toHaveLength(3);
    items.forEach((item, i) => {
      expect(norm(item.textContent)).toContain(`Рахунок ${i + 1}`);
      expect(norm(item.querySelector("b")!.textContent)).toBe(["1 100,00 €", "1 150,00 €", "1 200,00 €"][i]);
    });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    cleanup();

    const five = ui(<LineChart label="Залишки" currency="EUR" width={520} series={lineSeries(5)} />);
    const radios = within(screen.getByRole("radiogroup", { name: "Виділити лінію" })).getAllByRole("radio");
    expect(radios).toHaveLength(5);
    radios.forEach((r, i) => expect(norm(r.textContent)).toContain(`Рахунок ${i + 1}`));
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
    ]);
    expect(five.container.querySelectorAll("button.ws-chart-legend-button")).toHaveLength(5);
  });

  it("DS-16@PoC FR 7: the tooltip is compact and opens on hover and on keyboard focus of a column, with the series name, the category and the exact value", () => {
    // The tooltip is as wide as its content, at most 330 px, not a fixed width.
    const rule = css.match(/\.ws-chart-tip\s*\{[^}]*\}/)![0];
    expect(rule).toMatch(/inline-size:\s*max-content/);
    expect(rule).toMatch(/max-inline-size:\s*min\(330px,\s*100%\)/);

    const { container } = bar();
    const column = within(container).getByRole("img", { name: /Витрати.*січень 2026/ });
    act(() => column.focus());
    fireEvent.focus(column);
    const byFocus = norm(tip()?.textContent);
    expect(byFocus).toContain("Витрати");
    expect(byFocus).toContain("січень 2026");
    expect(byFocus).toContain("128 450,00 €");
    fireEvent.blur(column);
    expect(tip()).toBeNull();

    // Hover on the empty part of the column and on the segment itself, which lies over the hit area.
    fireEvent.pointerEnter(container.querySelectorAll(".ws-chart-hit")[0]!);
    expect(norm(tip()?.textContent)).toContain("128 450,00 €");
    fireEvent.pointerLeave(container.querySelectorAll(".ws-chart-hit")[0]!);
    expect(tip()).toBeNull();
    fireEvent.pointerEnter(column);
    expect(norm(tip()?.textContent)).toContain("128 450,00 €");
    cleanup();

    // A line chart: the focus on the plot opens the tooltip of the last step.
    ui(<LineChart label="Залишки" currency="EUR" width={520} series={lineSeries(2)} />);
    const plot = screen.getByRole("group", { name: "Залишки" });
    act(() => plot.focus());
    fireEvent.focus(plot);
    const line = norm(tip()?.textContent);
    expect(line).toContain("Рахунок 1");
    expect(line).toContain("1 100,00 €");
  });

  it("DS-16@PoC EC1: a long series name in the legend stays on one line with an ellipsis and shows the full name in a tooltip on hover and on keyboard focus", () => {
    const LONG =
      "Витрати на подорожі, відпустки й довгі поїздки до родичів за кордон і ПодорожіДужеДовгаНазва";
    expect(css).toMatch(/\.ws-truncate\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
    const name = (i: number) => (i === 0 ? LONG : `Рахунок ${i + 1}`);

    // 1–3 lines: the legend row's name.
    const three = ui(<LineChart label="Залишки" currency="EUR" width={520} series={lineSeries(2, name)} />);
    const cut = three.container.querySelector<HTMLElement>(".ws-chart-legend-item .ws-truncate")!;
    expect(cut.textContent).toBe(LONG);
    expect(cut.getAttribute("tabindex")).toBe("0");
    fireEvent.mouseEnter(cut);
    expect(document.querySelector(".ws-tooltip")?.textContent).toBe(LONG);
    fireEvent.mouseLeave(cut);
    fireEvent.focus(cut);
    expect(document.querySelector(".ws-tooltip")?.textContent).toBe(LONG);
    cleanup();

    // 4+ lines: the legend button itself carries the tooltip, so no focusable element sits inside a button.
    ui(<LineChart label="Залишки" currency="EUR" width={520} series={lineSeries(4, name)} />);
    const first = screen.getAllByRole("radio")[0]!;
    expect(first.querySelector("[tabindex]")).toBeNull();
    expect(first.querySelector(".ws-truncate")!.textContent).toBe(LONG);
    fireEvent.focus(first);
    expect(document.querySelector(".ws-tooltip")?.textContent).toBe(LONG);
    cleanup();

    // The bar chart legend has the same row.
    const bars = bar({ series: [{ id: "s", name: LONG, values: ["100", "200", "300"] }] });
    const barCut = bars.container.querySelector<HTMLElement>(".ws-chart-legend-item .ws-truncate")!;
    expect(barCut.getAttribute("tabindex")).toBe("0");
    fireEvent.focus(barCut);
    expect(norm(document.querySelector(".ws-tooltip")?.textContent)).toContain(LONG);
  });

  it("DS-16@PoC EC1: beside a wide plot the 1–3 line legend takes only the rest of the row, so a long name ends in an ellipsis instead of pushing its value out", () => {
    const { container } = ui(
      <LineChart label="Залишки" currency="EUR" width={900} series={lineSeries(2, () => "Д".repeat(100))} />,
    );
    // The rule below applies: the chart is wide and the 1–3 legend is a direct child of the layout row.
    expect(container.querySelector(".ws-chart")!.classList.contains("ws-chart--wide")).toBe(true);
    expect(container.querySelector(".ws-chart-layout > ul.ws-chart-legend")).not.toBeNull();
    const rule = css.match(/\.ws-chart--wide \.ws-chart-layout > \.ws-chart-legend\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/flex:\s*1 1 0/);
    expect(rule).toMatch(/min-inline-size:\s*0/);
  });
});

describe("DS-07@PoC stacked columns", () => {
  it("DS-07@PoC EC1: the empty segment of a stacked column is not drawn — no DOM node for a zero or missing value", () => {
    const { container } = bar({
      series: [
        { id: "food", name: "Їжа", values: ["300", "0", "250"] },
        { id: "fun", name: "Розваги", values: ["120", "80", null] },
      ],
    });
    const labels = [...container.querySelectorAll(".ws-chart-bar")].map(
      (g) => g.getAttribute("aria-label") ?? "",
    );
    // Six cells, two of them empty: four segments, and none for «Їжа · лютий» (0) or «Розваги · березень» (no value).
    expect(labels).toHaveLength(4);
    expect(labels.some((l) => l.includes("Їжа") && l.includes("лютий 2026"))).toBe(false);
    expect(labels.some((l) => l.includes("Розваги") && l.includes("березень 2026"))).toBe(false);
    expect(container.querySelector('[data-segment="food-1"]')).toBeNull();
    expect(container.querySelector('[data-segment="fun-2"]')).toBeNull();
    expect(container.querySelector('[data-segment="food-0"]')).not.toBeNull();
  });
});
