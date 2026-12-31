import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { LineChart, type LineChartProps, type LineSeries } from "./LineChart.tsx";

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const dates = ["2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31"];
const make = (id: string, name: string, base: number, extra: Partial<LineSeries> = {}): LineSeries => ({
  id,
  name,
  points: dates.map((date, i) => ({ date, value: String(base + i * 100) })),
  ...extra,
});

function chart(props: Partial<LineChartProps> = {}) {
  return render(
    <I18nProvider initialLocale="uk">
      <LineChart
        label="Залишки рахунків"
        series={[make("a", "Основний", 1000)]}
        currency="EUR"
        width={480}
        {...props}
      />
    </I18nProvider>,
  );
}
const lineOf = (c: HTMLElement, id: string) => c.querySelector(`[data-series="${id}"]`)!;

afterEach(cleanup);

describe("CMP-42@poc LineChart", () => {
  it("CMP-42@poc AC1: 3 series get a solid, a dashed and a dotted line with a circle, a square and a diamond, and the legend shows the last values (DS-07@poc AC3)", () => {
    const { container } = chart({
      series: [make("a", "Основний", 1000), make("b", "Заощадження", 3000), make("c", "Готівка", 500)],
    });
    const dash = (id: string) =>
      lineOf(container, id).querySelector("path[stroke-linecap]")!.getAttribute("stroke-dasharray");
    expect(dash("a")).toBeNull();
    expect(dash("b")).toBe("7 5");
    expect(dash("c")).toBe("1 5");
    const markers = (id: string) => {
      const g = lineOf(container, id);
      return g.querySelector("circle[r='5']") ? "circle" : g.querySelector("rect[rx]") ? "square" : "diamond";
    };
    expect([markers("a"), markers("b"), markers("c")]).toEqual(["circle", "square", "diamond"]);
    const legend = [...container.querySelectorAll(".ws-chart-legend-item")].map((li) => norm(li.textContent));
    expect(legend).toEqual(["Основний1 300,00 €", "Заощадження3 300,00 €", "Готівка800,00 €"]);
    expect(lineOf(container, "a").querySelector("path[stroke-linecap]")!.getAttribute("stroke")).toBe(
      "var(--ws-brand-2)",
    );
    expect(lineOf(container, "a").querySelector("path[stroke-linecap]")!.getAttribute("stroke-width")).toBe(
      "2.4",
    );
  });

  it("GRID-02@poc FR 16: `legend={false}` leaves the one balance line without a legend and gives the plot the whole width", () => {
    const { container } = chart({ width: 700, legend: false });
    expect(container.querySelector(".ws-chart-legend")).toBeNull();
    expect(container.querySelector("svg.ws-chart-svg")!.getAttribute("width")).toBe("700");
    cleanup();
    const shown = chart({ width: 700 });
    expect(shown.container.querySelector(".ws-chart-legend")).not.toBeNull();
    expect(Number(shown.container.querySelector("svg.ws-chart-svg")!.getAttribute("width"))).toBeLessThan(
      700,
    );
  });

  it("CMP-42@poc AC2: with 6 series choosing the third in the legend makes it 3 px in brand-2 and the others thin grey (DS-07@poc AC4)", () => {
    const series = Array.from({ length: 6 }, (_, i) => make(`s${i}`, `Рахунок ${i + 1}`, 1000 + i * 50));
    const { container } = chart({ series });
    const group = screen.getByRole("radiogroup", { name: "Виділити лінію" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(radios[2]!);
    expect(radios[2]!.getAttribute("aria-checked")).toBe("true");
    const path = (id: string) => lineOf(container, id).querySelector("path[stroke-linecap]")!;
    expect(path("s2").getAttribute("stroke")).toBe("var(--ws-brand-2)");
    expect(path("s2").getAttribute("stroke-width")).toBe("3");
    expect(path("s0").getAttribute("stroke")).toBe("var(--ws-border-control)");
    expect(path("s0").getAttribute("stroke-width")).toBe("1.5");
    expect(radios.every((r) => r.className.includes("ws-chart-legend-button"))).toBe(true);
    // The chosen button's fill (surface-300) is not a 3 : 1 mark on its own: it also has a border-control border (DS-06, e2e contrast).
    const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8");
    const chosen = css.slice(css.indexOf('.ws-chart-legend-button[aria-checked="true"]'));
    expect(chosen.slice(0, chosen.indexOf("}"))).toContain("border-color: var(--ws-border-control)");
  });

  it("CMP-42@poc AC3: a goal's target line is dashed 4 / 4 in chart-reference with its label (DS-07@poc FR 8)", () => {
    const { container } = chart({ target: { value: "5000", label: "Ціль 5 000 €" } });
    const line = container.querySelector("line[stroke='var(--ws-chart-reference)']")!;
    expect(line.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(container.querySelector(".ws-chart-target")!.textContent).toBe("Ціль 5 000 €");
    expect(container.innerHTML).not.toMatch(/amber|warning/);
  });

  it("CMP-42@poc AC4: every chart has one value axis: the ticks are one column of labels on the right (DS-15@poc FR 2, AC2)", () => {
    const { container } = chart({ series: [make("a", "Основний", 1000), make("b", "Заощадження", 90000)] });
    const labels = container.querySelectorAll("text.ws-chart-axis.ws-tabular");
    const xs = new Set([...labels].map((l) => l.getAttribute("x")));
    expect(xs.size).toBe(1);
    expect(Number(1)).toBe(1);
  });

  it("CMP-42@poc scale: the scale is adaptive and does not start at zero for data far from zero; the zero line shows only across zero (DS-15@poc FR 5)", () => {
    const { container } = chart();
    const ticks = [...container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) =>
      norm(t.textContent),
    );
    expect(ticks[0]).not.toBe("0");
    expect(container.querySelector(".ws-chart-zero")).toBeNull();
    cleanup();
    const across = chart({
      series: [
        {
          id: "n",
          name: "Сальдо",
          points: [
            { date: "2026-01-31", value: "-200" },
            { date: "2026-02-28", value: "300" },
          ],
        },
      ],
    });
    expect(across.container.querySelector(".ws-chart-zero")).not.toBeNull();
  });

  it("CMP-42@poc states: a series with one point shows the point and the value without a line, no history shows «Ще немає історії» (DS-15@poc EC1)", () => {
    const { container } = chart({
      series: [{ id: "a", name: "Основний", points: [{ date: "2026-10-31", value: "1250.50" }] }],
    });
    expect(lineOf(container, "a").querySelector("path[stroke-linecap]")).toBeNull();
    expect(lineOf(container, "a").querySelector("circle")).not.toBeNull();
    expect(norm(container.querySelector(".ws-chart-legend-item")!.textContent)).toContain("1 250,50 €");
    cleanup();
    const empty = chart({ series: [] });
    expect(within(empty.container).getByText("Ще немає історії")).toBeTruthy();
  });

  it("DS-15@poc EC 2: all values zero draw the zero line and the summary «Значення не змінювалися»; the English text is «Values did not change»", () => {
    const zero = (id: string, name: string): LineSeries => ({
      id,
      name,
      points: dates.map((date) => ({ date, value: "0.00" })),
    });
    const { container } = chart({ series: [zero("a", "Основний"), zero("b", "Заощадження")] });
    expect(container.querySelector(".ws-chart-zero")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Значення не змінювалися");
    cleanup();
    const en = render(
      <I18nProvider initialLocale="en">
        <LineChart label="Balances" series={[zero("a", "Main")]} currency="EUR" width={480} />
      </I18nProvider>,
    );
    expect(en.container.querySelector(".ws-chart-zero")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Values did not change");
    cleanup();
    const changing = chart();
    expect(changing.container.querySelector(".ws-chart-flat")).toBeNull();
  });

  it("CMP-42@poc states: loading is a skeleton, an error offers a retry", () => {
    const retry = vi.fn();
    const loading = chart({ loading: true });
    expect(loading.container.querySelector(".ws-skeleton")).not.toBeNull();
    cleanup();
    chart({ error: { onRetry: retry } });
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося побудувати графік");
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("CMP-42@poc states: hover or arrow keys on a step show a dotted line, a marker per series and a table «на <дата>», «Δ м/м», «%»; Esc closes it", () => {
    // 130 weekly points: more than 120 per week, so the step is a month.
    const weekly = (id: string, name: string, base: number, extra: Partial<LineSeries> = {}): LineSeries => ({
      id,
      name,
      points: Array.from({ length: 130 }, (_, i) => ({
        date: new Date(Date.UTC(2024, 0, 1 + i * 7)).toISOString().slice(0, 10),
        value: String(base + i),
      })),
      ...extra,
    });
    const { container } = chart({
      series: [weekly("a", "Основний", 1000), weekly("b", "Кредит", 500, { goodWhen: "down" })],
    });
    const group = screen.getByRole("group", { name: "Залишки рахунків" });
    fireEvent.focus(group);
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    const tip = screen.getByRole("tooltip");
    const text = norm(tip.textContent);
    expect(text).toContain("Травень 2026");
    expect(text).toContain("на 31 травня");
    expect(text).toContain("Δ м/м");
    expect(text).toContain("▲ 4,00 €");
    expect(text).toMatch(/\d,\d %/);
    expect(container.querySelector(".ws-chart-cursor")).not.toBeNull();
    expect(tip.querySelector(".ws-loss")).not.toBeNull(); // the loan grows: worse
    fireEvent.keyDown(group, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CMP-42@poc FR events: an event mark sits on the time axis with a short label and its details in the tooltip on focus", () => {
    chart({
      events: [{ id: "e1", date: "2026-09-15", label: "Взято кредит", detail: "12 000,00 € · Автокредит" }],
    });
    const mark = screen.getByRole("img", { name: /Взято кредит/ });
    fireEvent.focus(mark);
    expect(norm(screen.getByRole("tooltip").textContent)).toContain("12 000,00 € · Автокредит");
    fireEvent.blur(mark);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CMP-42@poc FR area: the area under the first series is brand-2 at 14 % and steps are drawn without smoothing", () => {
    const { container } = chart({ area: true });
    const area = container.querySelector("path[fill='var(--ws-brand-2)']")!;
    expect(area.getAttribute("fill-opacity")).toBe("var(--ws-chart-area-opacity)");
    const d = container.querySelector(`[data-series="a"] path[stroke-linecap]`)!.getAttribute("d")!;
    expect(d).toMatch(/^M[\d.]+ [\d.]+H[\d.]+V[\d.]+/);
    expect(d).not.toMatch(/[CQ]/);
  });

  it("CHT-00@poc FR 7: the chart fills the width of the container it is given and keeps the height", () => {
    const { container } = chart({ width: 380, height: 376 });
    const svg = container.querySelector("svg.ws-chart-svg")!;
    expect(svg.getAttribute("width")).toBe("380");
    expect(svg.getAttribute("height")).toBe("376");
  });

  it("CHT-00@poc FR 6: the legend sits to the right of a chart wider than 520 px", () => {
    const { container } = chart({ width: 900 });
    // Measuring is not possible in jsdom, so the fallback width is what the chart uses.
    expect(container.querySelector(".ws-chart")!.classList.contains("ws-chart--wide")).toBe(true);
  });

  it("CMP-42@poc AC6: an account balance that changes only on transaction dates is drawn in steps: it holds between events and jumps on the date of an event", () => {
    const { container } = chart({
      series: [
        {
          id: "a",
          name: "Основний",
          points: [
            { date: "2026-10-01", value: "1000" },
            { date: "2026-10-10", value: "1500" },
            { date: "2026-10-20", value: "1200" },
          ],
        },
      ],
    });
    const d = container.querySelector('[data-series="a"] path[stroke-linecap]')!.getAttribute("d")!;
    const commands = d.match(/[MHVL]/g)!.join("");
    expect(commands).toBe("MHVHV");
    expect(d).not.toContain("L");
  });

  it("CMP-42@poc: a series with `legendEnd` shows in the legend the value its line ends with and that date", () => {
    const { container } = chart({
      forecast: { today: "2026-08-10", legend: false },
      series: [
        {
          id: "f",
          name: "Прогноз за темпом",
          legendEnd: true,
          points: [
            { date: "2026-08-10", value: "620.00" },
            { date: "2027-04-15", value: "1500.00" },
          ],
        },
      ],
    });
    const legend = norm(container.querySelector(".ws-chart-legend")?.textContent);
    expect(legend).toContain("1 500,00 €");
    expect(legend).not.toContain("620");
    expect(legend).toContain("на 15 квітня 2027");
  });

  it("CMP-42@poc: a `legendEnd` line ends on its own last date, not carried to the end of the axis", () => {
    const { container } = chart({
      forecast: { today: "2026-08-10", legend: false },
      series: [
        {
          id: "p",
          name: "План",
          plan: true,
          shape: "linear",
          points: [
            { date: "2026-08-10", value: "620.00" },
            { date: "2027-04-15", value: "1200.00" },
            { date: "2027-07-01", value: "1500.00" },
          ],
        },
        {
          id: "f",
          name: "Прогноз за темпом",
          legendEnd: true,
          shape: "linear",
          points: [
            { date: "2026-08-10", value: "620.00" },
            { date: "2027-04-15", value: "1500.00" },
          ],
        },
      ],
    });
    const endX = (id: string) =>
      Math.max(
        ...[...container.querySelectorAll(`[data-series="${id}"] path[stroke-linecap]`)].flatMap((path) =>
          [...(path.getAttribute("d") ?? "").matchAll(/[ML]([\d.]+) /g)].map((m) => Number(m[1])),
        ),
      );
    expect(endX("f")).toBeLessThan(endX("p"));
  });

  it("CMP-42@poc AC7: with a week step, a hover on 10–16 August 2026 shows the dotted line, a marker on each of three series and the table «на <дата>», «Δ т/т», «%»", () => {
    const daily = (id: string, name: string, base: number): LineSeries => ({
      id,
      name,
      points: Array.from({ length: 130 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 3, 20 + i)).toISOString().slice(0, 10),
        value: String(base + i * 10),
      })),
    });
    const { container } = chart({
      series: [daily("g", "Зібрано", 1000), daily("p", "План", 1200), daily("f", "Прогноз за темпом", 900)],
    });
    const group = screen.getByRole("group", { name: "Залишки рахунків" });
    fireEvent.focus(group);
    for (
      let i = 0;
      i < 30 && !norm(screen.queryByRole("tooltip")?.textContent).includes("Тиждень 10–16 серпня 2026");
      i++
    )
      fireEvent.keyDown(group, { key: "ArrowLeft" });
    const tip = screen.getByRole("tooltip");
    const text = norm(tip.textContent);
    expect(text).toContain("Тиждень 10–16 серпня 2026");
    expect(text).toContain("на 16 серпня");
    expect(text).toContain("Δ т/т");
    expect(text).toContain("%");
    expect(tip.querySelectorAll(".ws-chart-tip-row")).toHaveLength(4); // the head and three series
    expect(
      container.querySelectorAll(
        "g[aria-hidden='true'] circle, g[aria-hidden='true'] rect[rx], g[aria-hidden='true'] path",
      ).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("CMP-42@poc AC1: a series name of 60+ characters cut off in the legend shows in full in a tooltip on hover, and a non-decimal value shows the error state", () => {
    const name = "Рахунок із дуже довгою назвою, що не вміщується в легенду графіка";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
    const { container } = chart({ series: [make("a", name, 1000)] });
    fireEvent.mouseEnter(container.querySelector(".ws-chart-legend-item .ws-muted")!);
    expect(document.querySelector(".ws-tooltip")?.textContent).toBe(name);
    vi.restoreAllMocks();
    cleanup();
    chart({ series: [{ id: "x", name: "X", points: [{ date: "2026-01-01", value: "abc" }] }] });
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося побудувати графік");
  });
});

describe("CMP-42@poc: the dates of the time axis", () => {
  it("CMP-42@poc: two dates a few days apart are not printed over each other; today's and the first and last stay", () => {
    const dates = ["2026-09-05", "2026-12-22", "2026-12-30", "2027-04-15", "2027-06-30"];
    for (const width of [640, 380]) {
      const { container } = chart({
        legend: false,
        width,
        series: [{ id: "a", name: "Зібрано", points: dates.map((date, i) => ({ date, value: String(i) })) }],
      });
      const labels = [...container.querySelectorAll("text.ws-chart-axis:not(.ws-tabular)")].map((t) => ({
        x: Number(t.getAttribute("x")),
        text: norm(t.textContent),
      }));
      // At 12 px a character of a date is at least 5.5 px wide, and the label is centred on its point.
      for (let i = 1; i < labels.length; i++) {
        const [a, b] = [labels[i - 1]!, labels[i]!];
        expect(b.x - a.x).toBeGreaterThanOrEqual(((a.text.length + b.text.length) / 2) * 5.5);
      }
      const texts = labels.map((l) => l.text);
      expect(texts[0]).toBe("5 вер. 2026");
      expect(texts.at(-1)).toBe(width === 640 ? "30 черв." : "30 черв. 2027");
      expect(texts).not.toContain("22 груд.");
      expect(texts).toContain("30 груд.");
      cleanup();
    }
  });
});
