import { useState, type ComponentProps, type ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { SpendingVsBudgetChart, type SpendingDay } from "@willowsum/ui";

/**
 * CHT-02@accounts «Витрати проти бюджету» in the design-system gallery (canvas S-121, boards PlanBudget and
 * PlanBudgetOverspent): the full variant with the title and a container height, the crossing in «Швидше за план», an
 * overspend, no forecast, little data, one day, all zeros, a weekly period, long names and amounts, and the loading,
 * empty and error states — all on synthetic values.
 */
const cents = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const day = (d: number) => `2026-11-${String(d).padStart(2, "0")}`;

interface Plan {
  days?: number;
  today?: number;
  budget?: number;
  /** Mandatory payments: day → [name, amount]. */
  payments?: Record<number, [string, number][]>;
  /** Other spending per day up to today. */
  daily?: number;
  /** The forecast's daily spending after today; `null`: no forecast. */
  pace?: number | null;
  noSpending?: boolean;
}

/** A synthetic period: the plan is the payments on their dates plus the rest of the budget evenly by day. */
function period({
  days = 30,
  today = 12,
  budget = 3000,
  payments = {},
  daily = 40,
  pace = 40,
  noSpending = false,
}: Plan): SpendingDay[] {
  const mandatory = Object.values(payments)
    .flat()
    .reduce((sum, [, amount]) => sum + amount, 0);
  const rest = (budget - mandatory) / days;
  let plan = 0;
  let spent = 0;
  let forecast = 0;
  return Array.from({ length: days }, (_, i) => {
    const d = i + 1;
    const due = payments[d] ?? [];
    const paid = due.reduce((sum, [, amount]) => sum + amount, 0);
    plan += paid + rest;
    if (d <= today) spent += paid + daily;
    if (d === today) forecast = spent;
    else if (d > today && pace !== null) forecast += paid + pace;
    return {
      date: day(d),
      plan: cents(Math.max(0, plan)),
      spent: noSpending || d > today ? null : cents(spent),
      forecast: noSpending || pace === null || d < today ? null : cents(forecast),
      payments: due.map(([name, amount]) => ({ name, amount: cents(amount) })),
    };
  });
}

export function BudgetChartDemo() {
  const { t } = useI18n();
  const [retries, setRetries] = useState(0);
  const rent = t("gallery.budgetChart.rent");
  const kindergarten = t("gallery.budgetChart.kindergarten");
  const usual = { 1: [[rent, 1200]], 2: [[kindergarten, 300]] } as Record<number, [string, number][]>;
  const label = t("gallery.budgetChart.label");
  const case_ = (id: string, caption: string, body: ReactNode, fill = false) => (
    <figure className="gallery-charts__case" data-case={id}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      <div className={`ws-card${fill ? " gallery-budget-chart__fill" : ""}`}>{body}</div>
    </figure>
  );
  const chart = (props: Partial<ComponentProps<typeof SpendingVsBudgetChart>>) => (
    <SpendingVsBudgetChart
      label={label}
      currency="EUR"
      budget="3000"
      today={day(12)}
      days={period({ payments: usual })}
      {...props}
    />
  );

  return (
    <div className="gallery-charts">
      <p className="ws-muted">{t("gallery.budgetChart.intro")}</p>
      {case_(
        "budget-full",
        t("gallery.budgetChart.full"),
        chart({ title: <span className="ws-text-label">{t("gallery.budgetChart.title")}</span> }),
        true,
      )}
      {case_(
        "budget-faster",
        t("gallery.budgetChart.faster"),
        chart({ days: period({ payments: usual, daily: 60, pace: 95 }), pace: "faster", height: 260 }),
      )}
      <div className="gallery-charts__grid">
        {case_(
          "budget-over",
          t("gallery.budgetChart.over"),
          chart({
            days: period({ payments: usual, daily: 160, pace: 120 }),
            pace: "over",
            height: 240,
          }),
        )}
        {case_(
          "budget-no-forecast",
          t("gallery.budgetChart.noForecast"),
          chart({ days: period({ payments: usual, pace: null }), height: 240 }),
        )}
        {case_(
          "budget-few",
          t("gallery.budgetChart.few"),
          chart({ days: period({ payments: usual, noSpending: true }), height: 240 }),
        )}
        {case_(
          "budget-single",
          t("gallery.budgetChart.single"),
          chart({ today: day(1), days: period({ payments: usual, today: 1 }), height: 240 }),
        )}
        {case_(
          "budget-zero",
          t("gallery.budgetChart.zero"),
          chart({
            budget: "0",
            days: period({ budget: 0, daily: 0, pace: 0, noSpending: true }),
            height: 240,
          }),
        )}
        {case_(
          "budget-week",
          t("gallery.budgetChart.week"),
          chart({
            budget: "700",
            today: day(3),
            days: period({ days: 7, today: 3, budget: 700, daily: 110, pace: 120 }),
            pace: "faster",
            height: 240,
          }),
        )}
      </div>
      {case_(
        "budget-long",
        t("gallery.budgetChart.long"),
        chart({
          label: t("gallery.budgetChart.longLabel"),
          title: <span className="ws-text-label">{t("gallery.budgetChart.longLabel")}</span>,
          budget: "1250000",
          days: period({
            budget: 1250000,
            payments: {
              1: [[t("gallery.budgetChart.longPayment"), 480000.55]],
              5: [[t("gallery.budgetChart.longWord"), 125000.45]],
            },
            daily: 21000,
            pace: 26000,
          }),
          pace: "faster",
          height: 280,
        }),
      )}
      <div className="gallery-charts__grid">
        {case_("budget-loading", t("gallery.charts.loading"), chart({ loading: true, height: 200 }))}
        {case_("budget-empty", t("gallery.charts.empty"), chart({ days: [], height: 200 }))}
        {case_(
          "budget-error",
          t("gallery.charts.error", { count: String(retries) }),
          chart({
            days: [],
            height: 200,
            error: { onRetry: () => setRetries((n) => n + 1), code: "req-7f3a" },
          }),
        )}
      </div>
    </div>
  );
}
