import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart } from "./BarChart.tsx";
import { colors, contrastRatio } from "../tokens/index.ts";

/**
 * DS-01@PoC AC24 on `BarChart`: the columns of a spending chart by category take the colour of the category's chip,
 * «Інші · 4» is grey and last, the budget line is dashed 12 / 4 in `chart-reference`, and the chart paints nothing in
 * the «better / worse» greens and reds.
 */
afterEach(cleanup);

const categories = [
  { id: "food", label: "Продукти" },
  { id: "transport", label: "Транспорт" },
  { id: "cafe", label: "Кафе і ресторани" },
  { id: "other", label: "Інші · 4" },
];

const chart = () =>
  render(
    <I18nProvider initialLocale="uk">
      <BarChart
        label="Витрати за категоріями"
        currency="EUR"
        width={640}
        categories={categories}
        series={[
          {
            id: "spent",
            name: "Витрати",
            values: ["570", "60", "340", "120"],
            tone: "chart-cat-2",
            columnTones: ["chart-cat-2", "chart-cat-3", "chart-cat-7", "chart-other"],
          },
        ]}
        lines={[
          {
            id: "budget",
            name: "Бюджет",
            values: ["620", "50", "400", "150"],
            tone: "chart-reference",
            dash: [12, 4],
            step: true,
          },
        ]}
      />
    </I18nProvider>,
  );

describe("DS-01@PoC AC24: category columns and the budget line", () => {
  it("DS-01@PoC AC24: each column has the colour of its category's chip and «Інші · 4» is grey and last", () => {
    const { container } = chart();
    const fills = [...container.querySelectorAll<SVGPathElement>(".ws-chart-bar path")].map((p) =>
      p.getAttribute("fill"),
    );
    expect(fills).toEqual([
      "var(--ws-chart-cat-2)",
      "var(--ws-chart-cat-3)",
      "var(--ws-chart-cat-7)",
      "var(--ws-chart-other)",
    ]);
    expect(categories.at(-1)!.label).toBe("Інші · 4");
  });

  it("DS-01@PoC AC24: the budget line is dashed 12 / 4 in chart-reference", () => {
    const { container } = chart();
    const line = container.querySelector("[data-line='budget'] path, path[data-line='budget']");
    const stroked = [...container.querySelectorAll("path")].filter(
      (p) => p.getAttribute("stroke") === "var(--ws-chart-reference)",
    );
    expect(line ?? stroked[0]).not.toBeNull();
    expect(stroked.some((p) => p.getAttribute("stroke-dasharray") === "12 4")).toBe(true);
  });

  it("DS-01@PoC AC24: no green or red «better / worse» token is painted on the chart", () => {
    const { container } = chart();
    expect(container.innerHTML).not.toMatch(/--ws-(gain|loss)/);
  });

  it("DS-01@PoC AC24: the category colours hold 3 : 1 against the page ground (WCAG 1.4.11)", () => {
    for (const tone of ["chart-cat-2", "chart-cat-3", "chart-cat-7"] as const)
      expect(contrastRatio(colors[tone].light, colors["surface-100"].light)).toBeGreaterThanOrEqual(3);
  });

  it("DS-01@PoC AC24: colour is not the only mark: every column has its name under it (grey «Інші · 4» is 2.46 : 1, an owner question)", () => {
    const { container } = chart();
    const labels = [...container.querySelectorAll("text")].map((x) => x.textContent);
    for (const c of categories) expect(labels).toContain(c.label);
  });

  it("DS-01@PoC AC24: a dashed plan line without a named tone is chart-reference, not grey ink", () => {
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <BarChart
          label="Витрати"
          currency="EUR"
          width={640}
          categories={categories}
          series={[{ id: "s", name: "Витрати", values: ["1", "2", "3", "4"], tone: "chart-cat-2" }]}
          lines={[{ id: "plan", name: "Бюджет", values: ["2", "2", "2", "2"], dash: [12, 4], step: true }]}
        />
      </I18nProvider>,
    );
    const path = container.querySelector(".ws-chart-line path")!;
    expect(path.getAttribute("stroke")).toBe("var(--ws-chart-reference)");
    expect(path.getAttribute("stroke-dasharray")).toBe("12 4");
  });
});
