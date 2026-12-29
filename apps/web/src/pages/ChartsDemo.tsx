import { useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { GoalProjection } from "../planning/goals/GoalProjection.tsx";
import type { Goal } from "../planning/goals/model.ts";
import {
  BarChart,
  CHART_PERCENT,
  ChartViewButton,
  LineChart,
  PeriodSwitch,
  type BarCategory,
  type ChartPeriod,
  type LineSeries,
} from "@willowsum/ui";

/** DS-01@PoC FR 27: the charts with more than one planned view; the first of each list is built. */
const VIEW_CARDS = [
  { title: "trend.card.title", views: ["bars", "lines", "deviation"] },
  { title: "flow.where.title", views: ["band", "donut", "waterfall"] },
] as const;
const eur = (amount: string) => ({ amount, currency: "EUR" });
/** DS-17@PoC, BUD-05@PoC AC 8: a synthetic goal with a long name for the chart «Проєкція» under the goal's card. */
const DEMO_GOAL = {
  achieved: false,
  collected: eur("1000.00"),
  contributions: [],
  createdOn: "2026-07-14",
  forecastDate: "2027-03-01",
  id: "a0000000-0000-4000-8000-000000000001",
  name: "Відпустка в Італії з усією родиною та друзями на двадцять один день",
  pace: eur("250.00"),
  part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("1000.00") },
  spends: [],
  target: eur("4000.00"),
  targetDate: "2027-07-01",
} as unknown as Goal;

/**
 * CMP-47@PoC BarChart and CMP-42@PoC LineChart in the design-system gallery: every state of the canvas board
 * («Тренд витрат» S-133: bars, a hatched part, a stepped plan line, an income line, the tooltip table on hover or
 * focus) on synthetic values, long names, negative values, 8 series, and the loading, empty and error states.
 */
const MONTHS_UK = [
  "лист.",
  "груд.",
  "січ.",
  "лют.",
  "бер.",
  "квіт.",
  "трав.",
  "черв.",
  "лип.",
  "серп.",
  "вер.",
  "жовт.",
];
const FULL_UK = [
  "листопад 2025",
  "грудень 2025",
  "січень 2026",
  "лютий 2026",
  "березень 2026",
  "квітень 2026",
  "травень 2026",
  "червень 2026",
  "липень 2026",
  "серпень 2026",
  "вересень 2026",
  "жовтень 2026",
];
const SPENT = [
  "2486.79",
  "3637.87",
  "2628.93",
  "2496.07",
  "3288.69",
  "2513.54",
  "2743.72",
  "2737.48",
  "2375.77",
  "2931.59",
  "2455.99",
  "3144.46",
];
const GOAL = ["0", "0", "0", "0", "0", "0", "0", "0", "1450.00", "0", "0", "0"];
const INCOME = [
  "5380",
  "6920",
  "5380",
  "5380",
  "5450",
  "5450",
  "5450",
  "5450",
  "5450",
  "5550",
  "5550",
  "5550",
];
const PLAN = ["2900", "3400", "3000", "3000", "3000", "3000", "3000", "3000", "3000", "3000", "3000", "3000"];

const monthly = (): BarCategory[] =>
  MONTHS_UK.map((label, i) => ({ id: `m${i}`, label, full: FULL_UK[i] ?? label }));
const dates = (n: number, from: [number, number, number]) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(from[0], from[1] - 1, from[2] + i * 30)).toISOString().slice(0, 10),
  );
const balance = (base: number, slope: number, n = 12): { date: string; value: string }[] =>
  dates(n, [2025, 11, 30]).map((date, i) => ({
    date,
    value: (base + slope * i + ((i * 37) % 90)).toFixed(2),
  }));

/** DS-17: today for the forecast cases — the balances after June 2026 are a forecast. */
const FORECAST_TODAY = "2026-06-30";
/** DS-17 FR 2: the budget pace chart — spending accumulated by the days of November 2026, today the 18th. */
const PACE_TODAY = "2026-11-18";
const pace = (perDay: number): { date: string; value: string }[] =>
  Array.from({ length: 30 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    value: (perDay * (i + 1) + (perDay < 100 ? (i * 29) % 70 : 0)).toFixed(2),
  }));

const DAY_MS = 86_400_000;
/** CHT-01: a year of daily assets, net worth, and liabilities that change only on the dates of their events. */
const cht01Series = (names: { assets: string; debt: string; net: string }, days: number): LineSeries[] => {
  const end = Date.UTC(2026, 10, 30);
  const day = (i: number) => new Date(end - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10);
  const debt = (date: string) => (date < "2026-05-03" ? null : date < "2026-08-12" ? 180000 : 170000);
  const assets = (i: number) => 300000 + i * 40 + ((i * 53) % 700);
  const rows = Array.from({ length: days }, (_, i) => ({ date: day(i), a: assets(i), d: debt(day(i)) }));
  return [
    { id: "assets", name: names.assets, points: rows.map((r) => ({ date: r.date, value: String(r.a) })) },
    {
      id: "debt",
      name: names.debt,
      goodWhen: "down",
      points: [
        { date: "2026-05-03", value: "180000" },
        { date: "2026-08-12", value: "170000" },
      ].filter((p) => rows.some((r) => r.date <= p.date)),
    },
    {
      id: "net",
      name: names.net,
      points: rows.map((r) => ({ date: r.date, value: String(r.a - (r.d ?? 0)) })),
    },
  ];
};
const PERIOD_DAYS: Record<ChartPeriod, number> = { "1m": 30, "3m": 92, "1y": 365, all: 480 };

export function ChartsDemo() {
  const { t } = useI18n();
  const [clicked, setClicked] = useState<string | null>(null);
  const [retries, setRetries] = useState(0);
  const [period, setPeriod] = useState<ChartPeriod>("3m");
  const retry = { onRetry: () => setRetries((n) => n + 1), code: "req-7f3a" };
  const categories = monthly();
  const long =
    "Подорожі й відпустки — дуже довга назва категорії без розривів ПодорожіІВідпусткиДужеДовгаНазва";
  const seven: LineSeries[] = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i}`,
    name: i === 0 ? t("gallery.charts.longName") : t("gallery.charts.account", { n: String(i + 1) }),
    points: balance(1000 + i * 600, 40 + i * 10),
  }));
  const case_ = (id: string, caption: string, body: React.ReactNode) => (
    <figure className="gallery-charts__case" data-case={id}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      <div className="ws-card">{body}</div>
    </figure>
  );

  return (
    <div className="gallery-charts">
      <p className="ws-muted">{t("gallery.charts.intro")}</p>
      {case_(
        "view-button",
        t("gallery.charts.viewButton"),
        <div className="gallery-charts__views">
          {VIEW_CARDS.map(({ title, views }) => (
            <div key={title} className="gallery-charts__view-card">
              <span className="ws-text-label">{t(title)}</span>
              <ChartViewButton views={views} />
            </div>
          ))}
        </div>,
      )}
      {case_(
        "bar-trend",
        t("gallery.charts.barTrend"),
        <BarChart
          label={t("gallery.charts.spendLabel")}
          categories={categories}
          series={[
            {
              id: "spent",
              name: t("gallery.charts.spent"),
              values: SPENT,
              tone: "brand-2",
              goodWhen: "down",
            },
            {
              id: "goal",
              name: t("gallery.charts.fromGoals"),
              values: GOAL,
              tone: "brand-2",
              hatched: true,
              goodWhen: "down",
            },
          ]}
          lines={[
            {
              id: "income",
              name: t("gallery.charts.income"),
              values: INCOME,
              tone: "chart-group-income-2",
              marker: "square",
              goodWhen: "up",
            },
            {
              id: "plan",
              name: t("gallery.charts.plan"),
              values: PLAN,
              dash: [12, 4],
              marker: "diamond",
              step: true,
            },
          ]}
          currency="EUR"
          changeLabel={t("gallery.charts.changeLabel")}
          onBarClick={(i) => setClicked(FULL_UK[i] ?? null)}
        />,
      )}
      {case_(
        "bar-categories",
        t("gallery.charts.barCategories"),
        <BarChart
          label={t("gallery.charts.spendLabel")}
          categories={[
            { id: "food", label: t("gallery.charts.catFood") },
            { id: "transport", label: t("gallery.charts.catTransport") },
            { id: "cafe", label: t("gallery.charts.catCafe") },
            { id: "other", label: t("chart.other", { count: "4" }) },
          ]}
          series={[
            {
              id: "spent",
              name: t("gallery.charts.spent"),
              values: ["570", "60", "340", "120"],
              tone: "chart-cat-2",
              columnTones: ["chart-cat-2", "chart-cat-3", "chart-cat-7", "chart-other"],
            },
          ]}
          lines={[
            {
              id: "plan",
              name: t("gallery.charts.plan"),
              values: ["620", "50", "400", "150"],
              dash: [12, 4],
              step: true,
            },
          ]}
          currency="EUR"
          height={240}
        />,
      )}
      <p className="ws-muted" role="status" data-testid="clicked">
        {clicked ? t("gallery.charts.clicked", { period: clicked }) : t("gallery.charts.clickHint")}
      </p>
      <div className="gallery-charts__grid">
        {case_(
          "bar-single",
          t("gallery.charts.barSingle"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={categories.slice(7)}
            series={[{ id: "spent", name: t("gallery.charts.spent"), values: SPENT.slice(7) }]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-negative",
          t("gallery.charts.barNegative"),
          <BarChart
            label={t("gallery.charts.cht01Label")}
            categories={categories.slice(6, 11)}
            series={[
              {
                id: "net",
                name: t("gallery.charts.balance"),
                values: ["1840.50", "-420.00", "960.25", "-1310.80", "310.00"],
              },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-dotted",
          t("gallery.charts.barDotted"),
          <BarChart
            label={t("gallery.charts.cht01Label")}
            categories={categories.slice(6, 11)}
            series={[
              {
                id: "net",
                name: t("gallery.charts.balance"),
                values: ["2751.07", "2883.93", "1624.23", "2618.41", "3094.01"],
                tone: "brand-2",
              },
              {
                id: "goal",
                name: t("gallery.charts.fromGoals"),
                values: [null, null, "1450.00", null, null],
                tone: "brand-2",
                dotted: true,
              },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-percent",
          t("gallery.charts.barPercent"),
          <BarChart
            label={t("gallery.charts.rateLabel")}
            categories={categories.slice(6, 11)}
            series={[]}
            lines={[
              {
                id: "rate",
                name: t("gallery.charts.rate"),
                values: ["51.1", "53.6", null, "47.2", "55.7"],
                tone: "brand-2",
                goodWhen: "up",
              },
            ]}
            currency={CHART_PERCENT}
            height={240}
          />,
        )}
        {case_(
          "bar-other",
          t("gallery.charts.barOther"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={categories.slice(8)}
            series={Array.from({ length: 8 }, (_, i) => ({
              id: `c${i}`,
              name: t("gallery.charts.category", { n: String(i + 1) }),
              values: [0, 1, 2, 3].map((k) => String((8 - i) * 100 + k * 15)),
            }))}
            mode="stacked"
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-long",
          t("gallery.charts.barLong"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={[
              { id: "a", label: long },
              { id: "b", label: t("gallery.charts.food") },
              { id: "c", label: long.slice(0, 24) },
            ]}
            series={[
              { id: "spent", name: t("gallery.charts.longName"), values: ["1250000.00", "642.10", "88.40"] },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-zero",
          t("gallery.charts.barZero"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={categories.slice(9)}
            series={[
              { id: "spent", name: t("gallery.charts.spent"), values: SPENT.slice(9) },
              { id: "goals", name: t("gallery.charts.fromGoals"), values: ["420.00", "0", "310.50"] },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "bar-loading",
          t("gallery.charts.loading"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={[]}
            series={[]}
            currency="EUR"
            height={160}
            loading
          />,
        )}
        {case_(
          "bar-empty",
          t("gallery.charts.empty"),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={[]}
            series={[]}
            currency="EUR"
            height={160}
          />,
        )}
        {case_(
          "bar-error",
          t("gallery.charts.error", { count: String(retries) }),
          <BarChart
            label={t("gallery.charts.spendLabel")}
            categories={[]}
            series={[]}
            currency="EUR"
            height={160}
            error={retry}
          />,
        )}
      </div>
      {case_(
        "line-three",
        t("gallery.charts.lineThree"),
        <LineChart
          label={t("gallery.charts.accountsLabel")}
          series={[
            { id: "a", name: t("gallery.charts.main"), points: balance(1800, 60) },
            { id: "b", name: t("gallery.charts.savings"), points: balance(2400, 25) },
            { id: "c", name: t("gallery.charts.cash"), points: balance(900, -15) },
          ]}
          currency="EUR"
          height={280}
          events={[
            {
              id: "e1",
              date: "2026-03-15",
              label: t("gallery.charts.eventLoan"),
              detail: t("gallery.charts.eventLoanDetail"),
            },
            {
              id: "e2",
              date: "2026-08-10",
              label: t("gallery.charts.eventRepay"),
              detail: t("gallery.charts.eventRepayDetail"),
            },
          ]}
        />,
      )}
      {case_(
        "line-cht01",
        t("gallery.charts.cht01"),
        <>
          <PeriodSwitch value={period} onChange={setPeriod} />
          <LineChart
            label={t("gallery.charts.cht01Label")}
            series={cht01Series(
              {
                assets: t("gallery.charts.assets"),
                debt: t("gallery.charts.liabilities"),
                net: t("gallery.charts.netWorth"),
              },
              PERIOD_DAYS[period],
            )}
            currency="EUR"
            height={300}
            changeFormat="signed"
            summary={{
              period: t(`chart.period.change.${period}`),
              delta: t("delta.period.year"),
            }}
            events={[
              {
                id: "e1",
                date: "2026-05-03",
                label: t("gallery.charts.eventLoan"),
                detail: t("gallery.charts.eventMortgageDetail"),
              },
              {
                id: "e2",
                date: "2026-08-12",
                label: t("gallery.charts.eventRepay"),
                detail: t("gallery.charts.eventRepayDetail"),
              },
              {
                id: "e3",
                date: "2026-08-12",
                label: t("gallery.charts.eventFee"),
                detail: t("gallery.charts.eventFeeDetail"),
              },
            ]}
          />
        </>,
      )}
      {case_(
        "line-long",
        t("gallery.charts.lineLong"),
        <LineChart
          label={t("gallery.charts.accountsLabel")}
          series={[
            { id: "a", name: t("gallery.charts.longName"), points: balance(3200, 40) },
            { id: "b", name: t("gallery.charts.savings"), points: balance(2400, 25) },
          ]}
          currency="EUR"
          height={240}
        />,
      )}
      {case_(
        "line-six",
        t("gallery.charts.lineSix"),
        <LineChart label={t("gallery.charts.accountsLabel")} series={seven} currency="EUR" height={280} />,
      )}
      {case_(
        "line-forecast",
        t("gallery.charts.lineForecast"),
        <LineChart
          label={t("gallery.charts.accountsLabel")}
          series={[
            { id: "a", name: t("gallery.charts.longName"), points: balance(3200, 40) },
            { id: "b", name: t("gallery.charts.savings"), points: balance(2400, 25) },
          ]}
          currency="EUR"
          height={280}
          forecast={{ today: FORECAST_TODAY }}
        />,
      )}
      {case_(
        "line-forecast-pace",
        t("gallery.charts.lineForecastPace"),
        <LineChart
          label={t("gallery.charts.paceLabel")}
          series={[
            { id: "spent", name: t("gallery.charts.spent"), points: pace(82), shape: "linear" },
            { id: "plan", name: t("gallery.charts.plan"), points: pace(100), shape: "linear", plan: true },
          ]}
          currency="EUR"
          height={280}
          forecast={{ today: PACE_TODAY, style: "dotted" }}
        />,
      )}
      {case_(
        "goal-projection",
        t("gallery.charts.goalProjection"),
        <GoalProjection goal={DEMO_GOAL} today="2026-11-02" />,
      )}
      <div className="gallery-charts__grid">
        {case_(
          "line-area",
          t("gallery.charts.lineArea"),
          <LineChart
            label={t("gallery.charts.accountsLabel")}
            series={[{ id: "a", name: t("gallery.charts.main"), points: balance(1800, 60) }]}
            currency="EUR"
            height={240}
            area
          />,
        )}
        {case_(
          "line-target",
          t("gallery.charts.lineTarget"),
          <LineChart
            label={t("gallery.charts.goalLabel")}
            series={[{ id: "g", name: t("gallery.charts.saved"), points: balance(400, 220, 8) }]}
            currency="EUR"
            height={240}
            target={{ value: "3000", label: t("gallery.charts.goalTarget") }}
          />,
        )}
        {case_(
          "line-one",
          t("gallery.charts.lineOne"),
          <LineChart
            label={t("gallery.charts.accountsLabel")}
            series={[
              { id: "a", name: t("gallery.charts.main"), points: [{ date: "2026-10-31", value: "1250.50" }] },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "line-flat",
          t("gallery.charts.lineFlat"),
          <LineChart
            label={t("gallery.charts.accountsLabel")}
            series={[
              {
                id: "a",
                name: t("gallery.charts.main"),
                points: dates(12, [2025, 11, 30]).map((date) => ({ date, value: "0.00" })),
              },
            ]}
            currency="EUR"
            height={240}
          />,
        )}
        {case_(
          "line-loading",
          t("gallery.charts.loading"),
          <LineChart
            label={t("gallery.charts.accountsLabel")}
            series={[]}
            currency="EUR"
            height={160}
            loading
          />,
        )}
        {case_(
          "line-empty",
          t("gallery.charts.empty"),
          <LineChart label={t("gallery.charts.accountsLabel")} series={[]} currency="EUR" height={160} />,
        )}
        {case_(
          "line-error",
          t("gallery.charts.error", { count: String(retries) }),
          <LineChart
            label={t("gallery.charts.accountsLabel")}
            series={[]}
            currency="EUR"
            height={160}
            error={retry}
          />,
        )}
      </div>
    </div>
  );
}
