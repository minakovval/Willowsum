import { cleanup, render } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { BarChart } from "./BarChart.tsx";
import { LineChart } from "./LineChart.tsx";
import { AXIS_LABEL_OFFSET, axisRoom, labelWidth, PERCENT } from "./shared.tsx";
import { SpendingVsBudgetChart } from "./SpendingVsBudgetChart.tsx";

/** DS-16@poc FR 1: every tick of a money value axis says the currency; per cent axes do not (owner 2026-12-31). */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const ui = (node: React.ReactNode, locale: Locale = "uk") =>
  render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
const ticks = (c: HTMLElement) => [...c.querySelectorAll("text.ws-chart-axis.ws-tabular")];
const texts = (c: HTMLElement) => ticks(c).map((t) => norm(t.textContent));

const line = (values: string[], currency = "EUR", width = 520, locale: Locale = "uk") =>
  ui(
    <LineChart
      label="Проєкція"
      currency={currency}
      width={width}
      series={[
        {
          id: "s",
          name: "Зібрано",
          points: values.map((value, i) => ({ date: `2026-0${i + 1}-28`, value })),
        },
      ]}
    />,
    locale,
  ).container;
const bar = (values: string[], currency = "EUR", width = 320) =>
  ui(
    <BarChart
      label="Витрати"
      currency={currency}
      width={width}
      categories={values.map((_, i) => ({ id: `c${i}`, label: `к${i}`, full: `категорія ${i}` }))}
      series={[{ id: "s", name: "Витрати", values }]}
    />,
  ).container;
const budget = (currency: string) =>
  ui(
    <SpendingVsBudgetChart
      label="Витрати проти бюджету"
      currency={currency}
      budget="120000"
      today="2026-11-01"
      width={360}
      days={[
        { date: "2026-11-01", plan: "60000", spent: "50000", forecast: "50000", payments: [] },
        { date: "2026-11-02", plan: "120000", spent: null, forecast: "130000", payments: [] },
      ]}
    />,
  ).container;

/** No label of the value axis passes the right edge of its drawing. */
const fit = (c: HTMLElement) => {
  const width = Number(ticks(c)[0]!.closest("svg")!.getAttribute("width"));
  for (const t of ticks(c))
    expect(Number(t.getAttribute("x")) + labelWidth(t.textContent ?? "")).toBeLessThanOrEqual(width);
};

afterEach(cleanup);

describe("DS-16@poc FR 1, AC1: the currency on every tick of a money axis", () => {
  it("DS-16@poc AC1: a line chart says «120 тис. €» on every tick", () => {
    const c = line(["120000", "124000", "128450"]);
    expect(texts(c)).toContain("120 тис. €");
    for (const t of texts(c)) expect(t).toMatch(/^\d+ тис\. €$/);
    fit(c);
  });

  it("DS-16@poc FR 1: ticks below 1 000 and zero carry the currency too", () => {
    const c = bar(["100", "400"]);
    expect(texts(c)).toContain("0 €");
    for (const t of texts(c)) expect(t).toMatch(/^\d+ €$/);
    fit(c);
  });

  it("DS-16@poc FR 1: the symbol and its place follow the format of the language", () => {
    const c = line(["120000", "128450"], "EUR", 520, "en");
    for (const t of texts(c)) expect(t).toMatch(/^€\d+k$/);
    fit(c);
  });

  it("DS-16@poc FR 1: negative values and the hryvnia sign stay inside a narrow drawing", () => {
    const c = bar(["-1250000", "980000"], "UAH");
    expect(texts(c).some((t) => /^−[\d,]+ (тис\.|млн) ₴$/.test(t))).toBe(true);
    fit(c);
  });

  it("DS-16@poc FR 1: a currency without a symbol gives its code, and it still fits", () => {
    const c = line(["-1250000", "1980000"], "CHF", 320);
    expect(texts(c).some((t) => t.endsWith(" CHF"))).toBe(true);
    fit(c);
  });

  it("DS-16@poc FR 1: the chart of spending against the budget says the currency on every tick", () => {
    const c = budget("UAH");
    for (const t of texts(c)) expect(t).toMatch(/ ₴$/);
    fit(c);
  });

  it("DS-16@poc FR 1: a per cent axis has no currency", () => {
    const c = bar(["10", "40"], PERCENT);
    for (const t of texts(c)) expect(t).toMatch(/^\d+ %$/);
  });
});

describe("DS-16@poc FR 1: the room for a long tick", () => {
  // Widths measured in Chromium with the app's font at 12 px; jsdom measures nothing.
  it("DS-16@poc FR 1: «1,25 млн €», 64 px wide in the browser, fits right of the plot", () => {
    expect(axisRoom(0, ["1,25 млн €"])).toBeGreaterThanOrEqual(AXIS_LABEL_OFFSET + 64);
  });
});
