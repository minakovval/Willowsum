import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { LineChart, type LineChartProps, type LineSeries } from "./LineChart.tsx";
import { PeriodSwitch, type ChartPeriod } from "./PeriodSwitch.tsx";
import { chooseStep, niceScale } from "./math.ts";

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
const events = (id: string, name: string, list: [string, number][], extra = {}): LineSeries => ({
  id,
  name,
  points: list.map(([date, value]) => ({ date, value: String(value) })),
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
const hCount = (d: string) => (d.match(/H/g) ?? []).length;
const firstTip = () => {
  fireEvent.focus(group());
  fireEvent.keyDown(group(), { key: "ArrowLeft" });
  return screen.getByRole("tooltip");
};

afterEach(cleanup);

describe("CHT-01@PoC functional requirements", () => {
  it("CHT-01@PoC FR 1: the step is the finest of event, day, week, month, quarter, year with at most about 120 points", () => {
    const dates = (count: number) => Array.from({ length: count }, (_, i) => day("2020-01-01", i));
    expect(chooseStep(dates(92))).toBe("day");
    expect(chooseStep(dates(365))).toBe("week");
    expect(chooseStep(dates(365 * 5))).toBe("month");
    expect(chooseStep(dates(365 * 12))).toBe("quarter");
    expect(chooseStep(dates(365 * 40))).toBe("year");
    // a few scattered events stay events
    expect(chooseStep(["2026-01-05", "2026-03-20", "2026-09-01"])).toBe("event");
    // the drawn chart follows: a year of days has about 53 steps, not 365
    const { container } = chart({ series: [daily("a", "Активи", "2025-11-01", 365, (i) => 1000 + i)] });
    expect(hCount(pathD(container, "a"))).toBeLessThanOrEqual(120);
    expect(norm(firstTip().textContent)).toContain("Δ т/т");
  });

  it("CHT-01@PoC FR 2: each series is a step line from its own events, not aligned to the others", () => {
    const { container } = chart({
      width: 640,
      series: [
        events("a", "Активи", [
          ["2026-01-10", 100],
          ["2026-02-20", 150],
          ["2026-04-01", 150],
          ["2026-06-30", 200],
        ]),
        events("l", "Зобов'язання", [
          ["2026-03-05", 50],
          ["2026-05-15", 40],
        ]),
      ],
    });
    const a = pathD(container, "a");
    const l = pathD(container, "l");
    expect(a).not.toMatch(/[LCQ]/);
    expect(l).not.toMatch(/[LCQ]/);
    // the value holds between events (horizontal runs) and jumps at the date of the next one
    const jumps = (d: string) => {
      const out: string[] = [];
      let prev = /^M[\d.]+ ([\d.]+)/.exec(d)![1]!;
      for (const m of d.matchAll(/H([\d.]+)V([\d.]+)/g)) {
        if (prev && m[2] !== prev) out.push(m[1]!);
        prev = m[2]!;
      }
      return out;
    };
    expect(a).toMatch(/H[\d.]+V[\d.]+/);
    expect(jumps(a)).toHaveLength(2); // 100 -> 150 -> 200, the repeated 150 is no jump
    expect(jumps(l)).toHaveLength(1); // its own single change, 50 -> 40
    expect(jumps(l).some((x) => jumps(a).includes(x))).toBe(false); // not aligned to the other series
    // each line starts at its own first event
    expect(Number(/^M([\d.]+)/.exec(l)![1])).toBeGreaterThan(Number(/^M([\d.]+)/.exec(a)![1]));
  });

  it("CHT-01@PoC FR 3: points are circles of the same radius at any width, the last point of each series has the marker of the series shape", () => {
    const series = [
      events("a", "Активи", [
        ["2026-01-10", 100],
        ["2026-02-10", 120],
        ["2026-03-10", 130],
      ]),
      events("l", "Зобов'язання", [
        ["2026-01-12", 50],
        ["2026-02-12", 40],
        ["2026-03-12", 30],
      ]),
      events("n", "Net worth", [
        ["2026-01-14", 50],
        ["2026-02-14", 80],
        ["2026-03-14", 100],
      ]),
    ];
    const radii = (w: number) => {
      const { container, unmount } = chart({ width: w, series });
      const r = [...container.querySelectorAll("[data-series='a'] circle")].map((c) => c.getAttribute("r"));
      unmount();
      return r;
    };
    const narrow = radii(320);
    expect(narrow.length).toBeGreaterThanOrEqual(2);
    expect(radii(1280)).toEqual(narrow);
    expect(narrow.every((r) => Number(r) > 0)).toBe(true);
    const { container } = chart({ series });
    // the series differ by the shape of the last marker, not only by colour
    const last = (id: string) => container.querySelector(`[data-series='${id}']`)!.lastElementChild!;
    const shapes = ["a", "l", "n"].map(
      (id) => last(id).tagName.toLowerCase() + (last(id).querySelector("*")?.tagName ?? ""),
    );
    expect(new Set(shapes).size).toBe(3);
  });

  it("CHT-01@PoC FR 4: the scale is adaptive, not from zero for data far from zero, and the zero line appears only with negative values", () => {
    const far = niceScale([300000, 344200], false);
    expect(far.min).toBeGreaterThan(0);
    expect(far.min).toBeLessThanOrEqual(300000 - 0.1 * 44200);
    expect(far.max).toBeGreaterThanOrEqual(344200 + 0.1 * 44200);
    const near = niceScale([100, 5000], false);
    expect(near.min).toBeLessThanOrEqual(0); // the 10 % margin crosses zero: the scale includes it
    const positive = chart({
      series: [
        events("n", "Net worth", [
          ["2026-01-31", 300000],
          ["2026-10-31", 344200],
        ]),
      ],
    });
    expect(positive.container.querySelector(".ws-chart-zero")).toBeNull();
    positive.unmount();
    const negative = chart({
      series: [
        events("n", "Net worth", [
          ["2026-01-31", -3000],
          ["2026-10-31", 4000],
        ]),
      ],
    });
    expect(negative.container.querySelector(".ws-chart-zero")).not.toBeNull();
  });

  it("CHT-01@PoC FR 5: the chart has one panel with one scale, no bottom liabilities panel, no second axis", () => {
    const { container } = chart({
      series: [
        daily("a", "Активи", "2026-01-01", 200, (i) => 900000 + i * 100),
        daily("l", "Зобов'язання", "2026-01-01", 200, () => 120),
        daily("n", "Net worth", "2026-01-01", 200, (i) => 899880 + i * 100),
      ],
    });
    // series of very different scale still share one plot and one value axis
    expect(container.querySelectorAll(".ws-chart-plot")).toHaveLength(1);
    expect(container.querySelectorAll("svg[role='group']")).toHaveLength(1);
    expect(container.querySelectorAll("[data-series]")).toHaveLength(3);
    const labelXs = new Set(
      [...container.querySelectorAll("text.ws-chart-axis.ws-tabular")].map((t) => t.getAttribute("x")),
    );
    expect(labelXs.size).toBe(1);
    expect(container.querySelector(".ws-chart-band, .ws-chart-gap, [data-axis='secondary']")).toBeNull();
  });

  it("CHT-01@PoC FR 6: event marks sit on the time axis with a short label, details are in the mark tooltip, marks of one step merge with a counter", () => {
    chart({
      width: 640,
      series: [daily("a", "Активи", "2025-11-01", 365, (i) => 1000 + i)],
      events: [
        { id: "e1", date: "2026-05-03", label: "Взято кредит", detail: "180 000,00 € · Іпотека" },
        { id: "e2", date: "2026-05-01", label: "Дострокове погашення", detail: "10 000,00 €" },
        { id: "e3", date: "2026-08-12", label: "Дострокове погашення", detail: "5 000,00 €" },
      ],
    });
    const marks = screen.getAllByRole("img", { name: /Взято кредит|Дострокове погашення/ });
    expect(marks).toHaveLength(2); // 1 and 3 May fall into one week step: one mark
    const merged = marks[0]!;
    expect(merged.textContent).toContain("2");
    expect(merged.querySelector("text")!.textContent).toBe("Дострокове погашення · 2");
    expect(marks[1]!.querySelector("text")!.textContent).toBe("Дострокове погашення");
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(marks[0]!);
    const tip = norm(screen.getByRole("tooltip").textContent);
    expect(tip).toContain("180 000,00 €");
    expect(tip).toContain("10 000,00 €");
    expect(tip).toContain("Іпотека");
  });

  it("CHT-01@PoC FR 7, DS-16@PoC FR 17: the tooltip table has a step title, «на <дата>», «Δ <крок>» and «%» columns, a row per series, «—» for no change, arrow or signs by the common rule", () => {
    const series = [
      daily("a", "Активи", "2026-01-01", 200, () => 5000),
      daily("l", "Зобов'язання", "2026-01-01", 200, (i) => 1000 + i * 10, { goodWhen: "down" }),
    ];
    const arrow = chart({ series });
    const tip = firstTip();
    expect(tip.querySelectorAll(".ws-chart-tip-row:not(.ws-chart-tip-head)")).toHaveLength(2); // a row per series
    const text = norm(tip.textContent);
    expect(text).toMatch(/Тиждень/);
    expect(text).toMatch(/на \d+ \S+/);
    expect(text).toContain("Δ т/т");
    expect(text).toContain("%");
    const rows = [...tip.querySelectorAll(".ws-chart-tip-row:not(.ws-chart-tip-head)")].map((r) =>
      norm(r.textContent),
    );
    const assets = rows.find((r) => r.startsWith("Активи"))!;
    const debt = rows.find((r) => r.startsWith("Зобов'язання"))!;
    expect(assets).toContain("—");
    expect(debt).toContain("▲"); // a rise with an arrow: no «+» or «−» on the amount or the percent
    expect(debt).not.toMatch(/[+−-]\d/);
    expect(tip.querySelector(".ws-loss")).not.toBeNull(); // liabilities grew: loss colour
    expect(tip.querySelectorAll(".ws-tabular").length).toBeGreaterThan(0);
    arrow.unmount();
    chart({ series, changeFormat: "signed" });
    const signed = norm(firstTip().textContent);
    expect(signed).not.toMatch(/[▲▼]/);
    expect(signed).toMatch(/\+\d[\d ]*,\d\d €/);
    expect(signed).toMatch(/\+\d[\d ]*,\d\d %/);
  });

  it("CHT-01@PoC FR 8: the arrows move the focus to the neighbouring step and show its tooltip, Esc closes it", () => {
    chart({ series: [daily("a", "Активи", "2026-10-01", 10, (i) => 100 + i)] });
    fireEvent.focus(group());
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
    const last = norm(screen.getByRole("tooltip").textContent);
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
    const before = norm(screen.getByRole("tooltip").textContent);
    expect(before).not.toBe(last);
    expect(before).toContain("8 жовтня 2026");
    fireEvent.keyDown(group(), { key: "ArrowRight" });
    expect(norm(screen.getByRole("tooltip").textContent)).toBe(last);
    fireEvent.keyDown(group(), { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    // after Esc the arrows work again
    fireEvent.keyDown(group(), { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  it("CHT-01@PoC FR 9: the legend names each series with its value on the last date, a line sample and a marker", () => {
    const { container } = chart({
      series: [
        events("a", "Активи", [
          ["2026-09-01", 400000],
          ["2026-09-20", 410000],
          ["2026-09-30", 415000],
        ]),
        events("l", "Зобов'язання", [
          ["2026-09-01", 12000],
          ["2026-09-25", 11500],
        ]),
      ],
    });
    const items = [...container.querySelectorAll(".ws-chart-legend-item")];
    expect(items.map((li) => norm(li.textContent))).toEqual([
      "Активи415 000,00 €",
      "Зобов'язання11 500,00 €",
    ]);
    const sample = (li: Element) => li.querySelector("svg")!.innerHTML;
    items.forEach((li) => {
      expect(li.querySelector("svg line")).not.toBeNull();
      expect(li.querySelector("svg circle, svg rect, svg path")).not.toBeNull();
    });
    expect(sample(items[0]!)).not.toBe(sample(items[1]!)); // distinct style, not colour alone
  });

  it("CHT-01@PoC FR 10, DS-16@PoC FR 17: the optional summary row «Зміна за <період>» has a column per series with value, amount and percent with the period mark, coloured good or bad", () => {
    const series = [
      events("a", "Активи", [
        ["2025-11-30", 50000],
        ["2026-11-30", 55000],
      ]),
      events(
        "l",
        "Зобов'язання",
        [
          ["2025-11-30", 12000],
          ["2026-11-30", 9000],
        ],
        { goodWhen: "down" },
      ),
    ];
    const without = chart({ series });
    expect(without.container.querySelector(".ws-chart-summary")).toBeNull();
    without.unmount();
    const { container } = chart({ series, summary: { period: "за рік", delta: "р/р" } });
    const summary = container.querySelector(".ws-chart-summary")!;
    expect(summary.querySelectorAll(".ws-chart-summary-column")).toHaveLength(2);
    const [assets, debt] = [...summary.querySelectorAll(".ws-chart-summary-column")].map((c) =>
      norm(c.textContent),
    );
    expect(assets).toContain("55 000 €");
    expect(assets).toMatch(/▲ 5 000 €.*10,0 % р\/р/);
    expect(debt).toContain("9 000 €");
    expect(debt).toMatch(/▼ 3 000 €.*25,0 % р\/р/);
    expect(summary.querySelectorAll(".ws-chart-summary-column")[1]!.querySelector(".ws-gain")).not.toBeNull();
  });

  it("CHT-01@PoC FR 12: the period switch is one segmented group «1М · 3М · 1Р · Усе», the chosen option is marked, and the change label names the chosen period", () => {
    const seen: ChartPeriod[] = [];
    const { rerender } = render(
      <I18nProvider initialLocale="uk">
        <PeriodSwitch value="3m" onChange={(p) => seen.push(p)} />
      </I18nProvider>,
    );
    expect(screen.getByRole("radiogroup", { name: "Період графіка" })).toBeTruthy();
    expect(screen.getAllByRole("radio").map((r) => r.parentElement!.textContent)).toEqual([
      "1М",
      "3М",
      "1Р",
      "Усе",
    ]);
    expect(screen.queryByRole("combobox")).toBeNull();
    const labels: Record<ChartPeriod, [string, string]> = {
      "1m": ["1М", "за місяць"],
      "3m": ["3М", "за 3 місяці"],
      "1y": ["1Р", "за рік"],
      all: ["Усе", "за весь час"],
    };
    for (const [period, [option, change]] of Object.entries(labels) as [ChartPeriod, [string, string]][]) {
      rerender(
        <I18nProvider initialLocale="uk">
          <PeriodSwitch value={period} onChange={(p) => seen.push(p)} />
        </I18nProvider>,
      );
      expect((screen.getByRole("radio", { name: option }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked)).toHaveLength(1);
      expect(screen.getByText(change)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("radio", { name: "1М" }));
    expect(seen).toEqual(["1m"]);
  });
});
