import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { LineChart, type LineChartProps, type LineSeries } from "./LineChart.tsx";
import { PeriodSwitch, type ChartPeriod } from "./PeriodSwitch.tsx";
import { niceScale } from "./math.ts";
import { useState } from "react";

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const day = (from: string, i: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
const daily = (
  id: string,
  name: string,
  from: string,
  count: number,
  at: (i: number) => number,
  extra = {},
): LineSeries => ({
  id,
  name,
  points: Array.from({ length: count }, (_, i) => ({ date: day(from, i), value: String(at(i)) })),
  ...extra,
});

function chart(props: Partial<LineChartProps>) {
  return render(
    <I18nProvider initialLocale="uk">
      <LineChart label="Баланс" series={[]} currency="EUR" width={480} {...props} />
    </I18nProvider>,
  );
}
const group = () => screen.getByRole("group", { name: "Баланс" });
const pathD = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-series="${id}"] path[stroke-linecap]`)!.getAttribute("d")!;
const walkTo = (title: string) => {
  fireEvent.focus(group());
  for (let i = 0; i < 80 && !norm(screen.queryByRole("tooltip")?.textContent).includes(title); i++)
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
  return screen.getByRole("tooltip");
};

afterEach(cleanup);

describe("CHT-01@PoC time series with several series", () => {
  it("CHT-01@PoC AC 1: a year of daily changes is drawn by weeks as steps, and the tooltip says «Тиждень …» and «Δ т/т»", () => {
    const { container } = chart({
      series: [daily("a", "Активи", "2025-11-01", 365, (i) => 50000 + i * 10)],
    });
    const d = pathD(container, "a");
    expect(d).not.toMatch(/[LCQ]/); // steps, no smoothing
    // weeks: 53 steps, not 365 days
    expect(d.match(/H/g)!.length).toBeLessThan(60);
    const tip = walkTo("Тиждень");
    expect(norm(tip.textContent)).toMatch(/Тиждень \d+/);
    expect(norm(tip.textContent)).toContain("Δ т/т");
  });

  it("CHT-01@PoC AC 2: 3 months of daily changes keep daily points and the tooltip column is «Δ д/д»", () => {
    const { container } = chart({ series: [daily("a", "Активи", "2026-08-01", 92, (i) => 1000 + i)] });
    expect(pathD(container, "a").match(/H/g)!.length).toBe(91);
    fireEvent.focus(group());
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
    const text = norm(screen.getByRole("tooltip").textContent);
    expect(text).toContain("Δ д/д");
    expect(text).toContain("30 жовтня 2026");
  });

  it("CHT-01@PoC AC 3: net worth from 300 000 to 344 200 gets a scale not from zero, 290 000 to 350 000 on round ticks (DS-15@PoC FR 5)", () => {
    const scale = niceScale([300000, 344200], false);
    expect(scale.min).toBe(290000);
    expect(scale.max).toBe(350000);
    expect(scale.ticks.every((t) => t % 10000 === 0)).toBe(true);
    const { container } = chart({
      series: [
        {
          id: "n",
          name: "Net worth",
          points: [
            { date: "2026-01-31", value: "300000" },
            { date: "2026-10-31", value: "344200" },
          ],
        },
      ],
    });
    const ticks = [...container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) =>
      norm(t.textContent),
    );
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks).not.toContain("0");
    expect(container.querySelector(".ws-chart-zero")).toBeNull();
  });

  it("CHT-01@PoC AC 4: a balance over 12 months is one panel with one value scale and a time axis, no second panel or axis (DS-15@PoC FR 2, AC2)", () => {
    const { container } = chart({
      series: [daily("a", "Баланс", "2025-11-01", 365, (i) => 1000 + (i % 40) * 5)],
    });
    expect(container.querySelectorAll(".ws-chart-plot")).toHaveLength(1);
    expect(container.querySelectorAll("svg[role='group']")).toHaveLength(1);
    const ticks = container.querySelectorAll("text.ws-chart-axis.ws-tabular");
    expect(new Set([...ticks].map((t) => t.getAttribute("x"))).size).toBe(1); // one column of value labels
    expect(container.querySelectorAll("text.ws-chart-axis:not(.ws-tabular)").length).toBeGreaterThan(1); // the time axis
  });

  it("CHT-01@PoC AC 5: the week of 21–27 September 2026 shows the dotted line, a marker per series and signed changes in the colour of good or bad", () => {
    const cut = (i: number) => day("2025-11-01", i) >= "2026-09-22";
    const { container } = chart({
      changeFormat: "signed",
      series: [
        daily("a", "Активи", "2025-11-01", 365, () => 50000),
        daily("l", "Зобов'язання", "2025-11-01", 365, (i) => (cut(i) ? 11500 : 12000), { goodWhen: "down" }),
      ],
    });
    const tip = walkTo("Тиждень 21–27 вересня 2026");
    const text = norm(tip.textContent);
    expect(text).toContain("на 27 вересня");
    expect(text).toContain("Δ т/т");
    expect(text).toContain("%");
    const rows = [...tip.querySelectorAll(".ws-chart-tip-row")].map((r) => norm(r.textContent));
    const liabilities = rows.find((r) => r.includes("Зобов'язання"))!;
    expect(liabilities).toMatch(/[−-]500,00 €/);
    expect(liabilities).toMatch(/[−-]4,17 %/);
    expect(liabilities).not.toMatch(/[▲▼]/);
    expect(tip.querySelector(".ws-gain")).not.toBeNull(); // the liabilities fell: gain colour
    const assets = rows.find((r) => r.startsWith("Активи"))!;
    expect(assets).toContain("—");
    expect(assets).not.toMatch(/%/);
    expect(container.querySelector(".ws-chart-cursor")).not.toBeNull();
    expect(
      container.querySelectorAll(
        "g[aria-hidden='true'] circle, g[aria-hidden='true'] rect[rx], g[aria-hidden='true'] path",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(tip.querySelectorAll(".ws-tabular").length).toBeGreaterThan(0);
  });

  it("CHT-01@PoC AC 6: a loan on 3 May and a repayment on 12 August are marks on the axis, and the liabilities step only on those dates", () => {
    const { container } = chart({
      width: 640,
      events: [
        { id: "e1", date: "2026-05-03", label: "Взято кредит", detail: "180 000,00 € · Іпотека" },
        { id: "e2", date: "2026-08-12", label: "Дострокове погашення", detail: "10 000,00 €" },
      ],
      series: [
        {
          id: "assets",
          name: "Активи",
          points: ["2026-02-10", "2026-06-20", "2026-10-05"].map((date, i) => ({
            date,
            value: String(300000 + i * 7000),
          })),
        },
        {
          id: "debt",
          name: "Зобов'язання",
          goodWhen: "down",
          points: [
            { date: "2026-05-03", value: "180000" },
            { date: "2026-08-12", value: "170000" },
          ],
        },
      ],
    });
    const marks = screen.getAllByRole("img", { name: /Взято кредит|Дострокове погашення/ });
    expect(marks).toHaveLength(2);
    expect(marks[0]!.getAttribute("aria-label")).toContain("3 трав. 2026");
    expect(marks[1]!.getAttribute("aria-label")).toContain("12 серп. 2026");
    // The liabilities path has two levels only and jumps at the x of the marks.
    const d = pathD(container, "debt");
    const ys = new Set([...d.matchAll(/[ML]?[\d.]+ ([\d.]+)|V([\d.]+)/g)].map((m) => m[1] ?? m[2]));
    expect(ys.size).toBe(2);
    let jumpX = 0;
    let prevY = "";
    for (const m of d.matchAll(/M([\d.]+) ([\d.]+)|H([\d.]+)V([\d.]+)/g)) {
      const y = m[2] ?? m[4]!;
      if (prevY && y !== prevY) jumpX = Number(m[3]);
      prevY = y;
    }
    const markX = Number(marks[1]!.querySelector("line")!.getAttribute("x1"));
    expect(jumpX).toBeCloseTo(markX, 0);
    // The assets line keeps its own events: it has no point on the dates of the debt.
    expect(pathD(container, "assets").match(/H/g)!.length).toBeLessThanOrEqual(5);
  });

  it("CHT-01@PoC AC 7: three series have a legend with «Активи», «Зобов'язання», «Net worth», their current values, a line sample and a marker", () => {
    const { container } = chart({
      series: [
        daily("a", "Активи", "2026-09-01", 30, (i) => 400000 + i),
        daily("l", "Зобов'язання", "2026-09-01", 30, () => 12000),
        daily("n", "Net worth", "2026-09-01", 30, (i) => 388000 + i),
      ],
    });
    const items = [...container.querySelectorAll(".ws-chart-legend-item")];
    expect(items.map((li) => norm(li.textContent))).toEqual([
      "Активи400 029,00 €",
      "Зобов'язання12 000,00 €",
      "Net worth388 029,00 €",
    ]);
    items.forEach((li) => {
      expect(li.querySelector("svg line")).not.toBeNull();
      expect(li.querySelector("svg circle, svg rect, svg path")).not.toBeNull();
    });
  });

  it("CHT-01@PoC AC 8: the right arrow moves to the next step and shows its tooltip, Esc closes the tooltip", () => {
    chart({ series: [daily("a", "Активи", "2026-10-01", 10, (i) => 100 + i)] });
    fireEvent.focus(group());
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
    const first = norm(screen.getByRole("tooltip").textContent);
    fireEvent.keyDown(group(), { key: "ArrowRight" });
    const second = norm(screen.getByRole("tooltip").textContent);
    expect(first).toContain("9 жовтня 2026");
    expect(second).toContain("10 жовтня 2026");
    fireEvent.keyDown(group(), { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CHT-01@PoC AC 9, DS-16@PoC FR 14: the summary row «Зміна за рік» shows the liabilities 15 000 € and a rise of 3 000 € and 25,0 % р/р in the colour of loss", () => {
    const { container } = chart({
      summary: { period: "за рік", delta: "р/р" },
      series: [
        {
          id: "l",
          name: "Зобов'язання",
          goodWhen: "down",
          points: [
            { date: "2025-11-30", value: "12000" },
            { date: "2026-11-30", value: "15000" },
          ],
        },
      ],
    });
    const summary = container.querySelector(".ws-chart-summary")!;
    const text = norm(summary.textContent);
    expect(text).toContain("Зміна за рік");
    expect(text).toContain("Зобов'язання");
    expect(text).toContain("15 000 €");
    expect(text).toContain("▲ 3 000 €");
    expect(text).not.toContain("15 000,00");
    expect(text).toContain("25,0 % р/р");
    expect(summary.querySelector(".ws-loss")).not.toBeNull();
    expect(summary.querySelector(".ws-loss")!.textContent).toContain("25,0");
  });

  it("CHT-01@PoC AC 10: the period switch is a group «1М · 3М · 1Р · Усе» with the chosen option marked, «3М» by the screen's default", () => {
    const Harness = () => {
      const [p, setP] = useState<ChartPeriod>("3m");
      return <PeriodSwitch value={p} onChange={setP} />;
    };
    render(
      <I18nProvider initialLocale="uk">
        <Harness />
      </I18nProvider>,
    );
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.parentElement!.textContent)).toEqual(["1М", "3М", "1Р", "Усе"]);
    expect((screen.getByRole("radio", { name: "3М" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("radiogroup", { name: "Період графіка" })).toBeTruthy();
    expect(screen.getByText("за 3 місяці")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Усе" }));
    expect((screen.getByRole("radio", { name: "Усе" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("за весь час")).toBeTruthy();
  });

  it("CHT-01@PoC EC 2: two events in one day are one mark with the counter 2 and both in the tooltip", () => {
    chart({
      series: [daily("a", "Активи", "2026-10-01", 10, (i) => 100 + i)],
      events: [
        { id: "e1", date: "2026-10-05", label: "Взято кредит", detail: "1 000,00 €" },
        { id: "e2", date: "2026-10-05", label: "Дострокове погашення", detail: "200,00 €" },
      ],
    });
    const marks = screen.getAllByRole("img", { name: /Взято кредит/ });
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toContain("2");
    fireEvent.focus(marks[0]!);
    const text = norm(screen.getByRole("tooltip").textContent);
    expect(text).toContain("Взято кредит");
    expect(text).toContain("Дострокове погашення");
  });
});
