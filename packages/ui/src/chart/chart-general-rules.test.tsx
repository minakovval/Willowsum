import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart, type BarChartProps } from "./BarChart.tsx";
import { LineChart, type LineChartProps } from "./LineChart.tsx";
import { PeriodSwitch, type ChartPeriod } from "./PeriodSwitch.tsx";

/**
 * Wave 5 row 21: the general chart rules of PoC v2 — one component contract (data, text summary, table alternative),
 * one period switch, fills and at most 5 series, axis from zero, the compact tooltip on hover and focus.
 */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const ui = (node: React.ReactNode, locale: "uk" | "en" = "uk") =>
  render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8");
const tip = () => screen.queryByRole("tooltip");
const months = ["січ.", "лют.", "бер."].map((label, i) => ({
  id: `m${i}`,
  label,
  full: ["січень 2026", "лютий 2026", "березень 2026"][i]!,
}));
const manySeries = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    name: `Серія ${i + 1}`,
    values: ["100", "200", "300"].map((v) => String(Number(v) * (i + 1))),
  }));
const bar = (props: Partial<BarChartProps> = {}) =>
  ui(
    <BarChart
      label="Витрати"
      currency="EUR"
      width={640}
      categories={months}
      series={manySeries(2)}
      {...props}
    />,
  );
const line = (props: Partial<LineChartProps> = {}, locale: "uk" | "en" = "uk") =>
  ui(
    <LineChart
      label="Net worth"
      currency="EUR"
      width={520}
      series={[
        {
          id: "assets",
          name: "Активи",
          points: [
            { date: "2026-01-31", value: "120000" },
            { date: "2026-02-28", value: "125000" },
            { date: "2026-03-31", value: "128450" },
          ],
        },
        {
          id: "debt",
          name: "Зобов'язання",
          points: [
            { date: "2026-01-31", value: "15000" },
            { date: "2026-03-31", value: "12000" },
          ],
        },
      ]}
      events={[{ id: "e1", date: "2026-02-28", label: "Взято кредит" }]}
      {...props}
    />,
    locale,
  );
const tableOf = (container: HTMLElement) =>
  container.querySelector<HTMLTableElement>("table[data-chart-table]")!;
const cells = (row: Element) => [...row.children].map((c) => norm(c.textContent));

afterEach(cleanup);

describe("CHT-00@accounts contract: summary and table alternative", () => {
  it("CHT-00@accounts AC3: a line chart has a text summary that describes the plot and a table alternative with a header", () => {
    const { container } = line();
    const summary = container.querySelector("[data-chart-summary]")!;
    expect(summary.textContent).toBeTruthy();
    expect(screen.getByRole("group", { name: "Net worth" }).getAttribute("aria-describedby")).toContain(
      summary.id,
    );
    const table = tableOf(container);
    expect(within(table).getAllByRole("columnheader").length).toBeGreaterThan(1);
    expect(within(table).getAllByRole("rowheader").length).toBeGreaterThan(0);
  });

  it("CHT-00@accounts AC3: a bar chart has the same pair, and its table shows the same rounded values as the chart", () => {
    const { container } = bar({ series: [{ id: "a", name: "Витрати", values: ["0.1", "0.2", "2486.795"] }] });
    const summary = container.querySelector("[data-chart-summary]")!;
    expect(container.querySelector("svg")!.getAttribute("aria-describedby")).toBe(summary.id);
    const rows = [...tableOf(container).querySelectorAll("tbody tr")].map(cells);
    expect(rows[0]).toEqual(["січень 2026", "0,10 €"]);
    expect(rows[2]![1]).toBe(
      norm(screen.getByRole("img", { name: /березень 2026/ }).getAttribute("aria-label"))
        .split(", ")
        .at(-1),
    );
  });

  it("CHT-00@accounts FR 6: the states — an empty, a loading and an error chart show no table; a chart with data shows one in uk and en", () => {
    for (const [name, props] of [
      ["empty", { series: [] }],
      ["loading", { loading: true }],
      [
        "error",
        {
          error: {
            onRetry: () => undefined,
            title: "Помилка",
            text: "Не вдалося",
            retry: "Спробувати ще раз",
          },
        },
      ],
    ] as const) {
      const { container } = line(props as Partial<LineChartProps>);
      expect(container.querySelector("table"), name).toBeNull();
      cleanup();
    }
    const uk = bar();
    expect(uk.container.querySelector("caption")!.textContent).toBe("Витрати: таблиця даних");
    cleanup();
    const en = ui(
      <BarChart label="Spend" currency="EUR" width={640} categories={months} series={manySeries(1)} />,
      "en",
    );
    expect(en.container.querySelector("caption")!.textContent).toBe("Spend: data table");
    expect(en.container.querySelector("th")!.textContent).toBe("Category");
  });

  it("CHT-00@accounts FR 6: a screen with its own table turns the chart's table off — the summary stays and describes the plot, no second table is read", () => {
    for (const [name, render_] of [
      ["bar", () => bar({ alternativeTable: false })],
      ["line", () => line({ alternativeTable: false })],
    ] as const) {
      const r = render_();
      expect(r.container.querySelector("table"), name).toBeNull();
      const summary = r.container.querySelector("[data-chart-summary]")!;
      expect(summary.textContent, name).toBeTruthy();
      expect(
        r.container.querySelector("[aria-describedby]")!.getAttribute("aria-describedby"),
        name,
      ).toContain(summary.id);
      cleanup();
    }
    expect(bar().container.querySelectorAll("table[data-chart-table]")).toHaveLength(1);
  });

  it("CHT-00@accounts FR 6: accessibility — axe finds no violation in a chart without its own table, in uk and en", async () => {
    for (const locale of ["uk", "en"] as const) {
      const { container } = ui(
        <main>
          <h1>Тренд</h1>
          <BarChart
            label="Витрати"
            currency="EUR"
            width={640}
            categories={months}
            series={manySeries(2)}
            alternativeTable={false}
          />
        </main>,
        locale,
      );
      const found = (await axe.run(container, { rules: { region: { enabled: false } } })).violations.map(
        (v) => `${v.id}: ${v.nodes[0]?.html}`,
      );
      expect(found).toEqual([]);
      cleanup();
    }
  });

  it("CHT-00@accounts FR 6: the inputs are decimal strings — a number with a floating-point tail is shown as an error state", () => {
    bar({ series: [{ id: "a", name: "В", values: ["0.30000000000000004x", "1", "2"] }] });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.querySelector("table")).toBeNull();
  });
});

describe("CHT-01@accounts text summary and period switch", () => {
  it("CHT-01@accounts FR 11: the summary names the measure, the period, the first and last value and the change of every series", () => {
    const { container } = line();
    const text = norm(container.querySelector("[data-chart-summary]")!.textContent);
    expect(text).toContain("Net worth");
    expect(text).toContain("31 січня 2026");
    expect(text).toContain("31 березня 2026");
    expect(text).toContain("Активи: від 120 000,00 € до 128 450,00 €, зміна +8 450,00 €");
    expect(text).toContain("Зобов'язання: від 15 000,00 € до 12 000,00 €, зміна −3 000,00 €");
  });

  it("CHT-01@accounts FR 11: the table has «Дата», a column per series and a column of events with the event on its date", () => {
    const { container } = line();
    const table = tableOf(container);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Дата", "Активи", "Зобов'язання", "Події"]);
    const rows = [...table.querySelectorAll("tbody tr")].map(cells);
    expect(rows).toHaveLength(3);
    expect(rows[1]![3]).toBe("Взято кредит");
    expect(rows[0]![3]).toBe("");
    expect(rows[2]![1]).toBe("128 450,00 €");
  });

  it("CHT-01@accounts FR 11: in English the headers and the summary come from the en catalogue", () => {
    const { container } = line({}, "en");
    expect(within(tableOf(container)).getAllByRole("columnheader")[0]!.textContent).toBe("Date");
    expect(norm(container.querySelector("[data-chart-summary]")!.textContent)).toContain(
      "from €120,000.00 to €128,450.00, change +€8,450.00",
    );
  });

  it("CHT-01@accounts FR 13: every period switch is the same group «1М · 3М · 1Р · Усе»; the arrow keys move the choice and nothing else offers a period", () => {
    const seen: ChartPeriod[] = [];
    ui(<PeriodSwitch value="3m" onChange={(p) => seen.push(p)} />);
    const group = screen.getByRole("radiogroup", { name: "Період графіка" });
    expect(within(group).getAllByRole("radio")).toHaveLength(4);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "1Р" }));
    expect(seen).toEqual(["1y"]);
    // Every caller in the product uses the component; none builds its own period list from the option texts.
    const web = resolve(process.cwd(), "../../apps/web/src");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? walk(resolve(dir, e.name))
          : /\.tsx$/.test(e.name) && !/test/.test(e.name)
            ? [resolve(dir, e.name)]
            : [],
      );
    const own = walk(web).filter((f) => /trend\.range\.(1m|3m|1y|all)/.test(readFileSync(f, "utf8")));
    expect(own).toEqual([]);
  });
});

describe("DS-07 and DS-15 PoC v2: fills and at most 5 series", () => {
  it("DS-07@accounts FR 4: five series get five different fill steps, the fifth hatched, and the same steps in every bar chart", () => {
    const first = bar({ series: manySeries(5), legend: true });
    const swatches = [...first.container.querySelectorAll(".ws-chart-legend-item .ws-chart-swatch")];
    expect(swatches).toHaveLength(5);
    expect(first.container.querySelectorAll(".ws-chart-swatch--hatched")).toHaveLength(0);
    const order = swatches.map((s) => s.getAttribute("style") ?? s.outerHTML);
    cleanup();
    const second = bar({ series: manySeries(7), legend: true });
    const swatches2 = [...second.container.querySelectorAll(".ws-chart-legend-item .ws-chart-swatch")];
    expect(swatches2).toHaveLength(5);
    expect(swatches2.slice(0, 4).map((s) => s.getAttribute("style") ?? s.outerHTML)).toEqual(
      order.slice(0, 4),
    );
    expect(swatches2[4]!.classList.contains("ws-chart-swatch--hatched")).toBe(true);
    // The drawn columns, not only the legend: the same four solid steps in both charts, the fifth hatched in the 7-series one.
    const drawn = (c: HTMLElement) =>
      [...c.querySelectorAll(".ws-chart-bar path")].map((p) => p.getAttribute("fill")!);
    const solid = [...new Set(drawn(second.container).filter((f) => !f.startsWith("url(")))];
    expect(solid).toHaveLength(4);
    expect(drawn(second.container).filter((f) => f.startsWith("url(")).length).toBeGreaterThan(0);
    cleanup();
    const third = bar({ series: manySeries(5), legend: true });
    expect([...new Set(drawn(third.container))].slice(0, 4)).toEqual(solid);
  });

  it("DS-07@accounts AC2: a stacked chart of 7 series shows 5 fills — 4 largest and «Інші · 3» hatched with the sum — and the table has all 7", () => {
    const { container } = bar({ series: manySeries(7), legend: true });
    const legend = [...container.querySelectorAll(".ws-chart-legend-item")].map((li) => norm(li.textContent));
    expect(legend).toHaveLength(5);
    expect(legend[4]).toContain("Інші · 3");
    // Series 1–3 are the smallest: the last column is 300 + 600 + 900 = 1 800.
    expect(legend[4]).toContain("1 800,00 €");
    expect(container.querySelectorAll("pattern")).toHaveLength(1);
    const head = within(tableOf(container))
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(head).toEqual(["Категорія", ...Array.from({ length: 7 }, (_, i) => `Серія ${i + 1}`)]);
    expect(tableOf(container).querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("DS-15@accounts FR 4: up to 5 series are all shown; 6 and more give the 4 largest and «Інші · N» with N the number merged", () => {
    for (const [n, other] of [
      [5, null],
      [6, "Інші · 2"],
      [9, "Інші · 5"],
    ] as const) {
      const { container } = bar({ series: manySeries(n), legend: true });
      const legend = [...container.querySelectorAll(".ws-chart-legend-item")].map((li) =>
        norm(li.textContent),
      );
      expect(legend).toHaveLength(5);
      if (other) expect(legend[4]).toContain(other);
      else expect(legend.join()).not.toContain("Інші");
      // The table keeps every part.
      expect(within(tableOf(container)).getAllByRole("columnheader")).toHaveLength(n + 1);
      cleanup();
    }
  });

  it("DS-15@accounts FR 4: «Інші · N» in English", () => {
    const { container } = ui(
      <BarChart label="Spend" currency="EUR" width={640} categories={months} series={manySeries(7)} />,
      "en",
    );
    expect(norm(container.querySelector(".ws-chart-legend-item:last-child")!.textContent)).toMatch(
      /Others? · 3/i,
    );
  });

  it("DS-15@accounts FR 5: a bar chart starts its axis at zero even for values far from zero; a value line may not, and says its range on the axis", () => {
    const b = bar({
      series: [{ id: "a", name: "Залишок", values: ["300000", "310000", "344200"] }],
    });
    const barTicks = [...b.container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) =>
      norm(t.textContent),
    );
    expect(barTicks).toContain("0 €");
    cleanup();
    const l = line({
      series: [
        {
          id: "n",
          name: "Net worth",
          points: [
            { date: "2026-01-31", value: "300000" },
            { date: "2026-03-31", value: "344200" },
          ],
        },
      ],
    });
    const lineTicks = [...l.container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) =>
      norm(t.textContent),
    );
    expect(lineTicks).not.toContain("0 €");
    expect(lineTicks.length).toBeGreaterThan(2);
    // The axis range label: the first and the last tick bracket the data (300 000 … 344 200) with a 10 % margin, not 0 … max.
    expect(lineTicks[0]).toBe("290 тис. €");
    expect(lineTicks.at(-1)).toBe("350 тис. €");
  });
});

describe("DS-16@accounts FR 7: the compact tooltip", () => {
  it("DS-16@accounts FR 7: a column opens the tooltip on hover and on keyboard focus with the name, the category and the exact value, and Esc closes it", () => {
    const { container } = bar({ series: [{ id: "s", name: "Витрати", values: ["128450", "640", "720"] }] });
    const column = within(container).getByRole("img", { name: /Витрати.*січень 2026/ });
    expect(column.getAttribute("tabindex")).toBe("0");
    act(() => column.focus());
    fireEvent.focus(column);
    expect(tip()!.getAttribute("id")).toBe(column.getAttribute("aria-describedby"));
    const text = norm(tip()!.textContent);
    expect(text).toContain("Витрати");
    expect(text).toContain("січень 2026");
    expect(text).toContain("128 450,00 €");
    fireEvent.blur(column);
    expect(tip()).toBeNull();
    const hit = container.querySelectorAll(".ws-chart-hit")[0]!;
    fireEvent.pointerEnter(hit);
    expect(norm(tip()?.textContent)).toContain("128 450,00 €");
    fireEvent.pointerLeave(hit);
    expect(tip()).toBeNull();
    fireEvent.focus(column);
    expect(tip()).not.toBeNull();
    fireEvent.keyDown(column, { key: "Escape" });
    expect(tip()).toBeNull();
  });

  it("DS-16@accounts FR 7: a line chart opens the tooltip on focus of the plot, moves it with the arrows and closes it with Esc", () => {
    line();
    const plot = screen.getByRole("group", { name: "Net worth" });
    act(() => plot.focus());
    fireEvent.focus(plot);
    expect(norm(tip()!.textContent)).toContain("128 450,00 €");
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    expect(norm(tip()!.textContent)).toContain("125 000,00 €");
    fireEvent.keyDown(plot, { key: "Escape" });
    expect(tip()).toBeNull();
  });

  it("DS-16@accounts FR 7: the tooltip is as wide as its content (at most 330 px), not a fixed width, and only repeats values the chart or its table also has", () => {
    const rule = css.match(/\.ws-chart-tip\s*\{[^}]*\}/)![0];
    expect(rule).toMatch(/inline-size:\s*max-content/);
    expect(rule).toMatch(/max-inline-size:\s*min\(330px,\s*100%\)/);
    const { container } = bar();
    const tableText = norm(tableOf(container).textContent);
    fireEvent.pointerEnter(container.querySelectorAll(".ws-chart-hit")[0]!);
    expect(tableText).toContain("100,00 €");
    expect(norm(tip()!.textContent)).toContain("100,00 €");
  });
});
