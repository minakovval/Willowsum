import { formatMoney, useI18n } from "@willowsum/i18n";
import { ChartViewButton, LineChart } from "@willowsum/ui";
import type { Goal } from "./model.ts";
import { dayWithYear } from "../../recurring/format.ts";
import { asOf, projectionSeries } from "./projection.ts";

/** BUD-05@PoC AC 8 (S-137): the chart «Проєкція» under the goal's card — `LineChart` (CMP-42) with the three series,
 * and the view button with the menu of its views in its heading (DS-01@PoC FR27). */
export function GoalProjection({ goal, today }: { goal: Goal; today: string }) {
  const { t, locale } = useI18n();
  const series = projectionSeries(goal, today, {
    collected: t("planning.goals.projection.collected"),
    plan: t("planning.goals.projection.plan"),
    forecast: t("planning.goals.projection.forecast"),
  });
  if (series === null || goal.targetDate === null) return null;
  // UX guide 4.8: the same facts the chart draws, as an answer to «am I on track».
  const money = (m: Goal["target"]) => formatMoney(locale, m.amount, m.currency);
  const answer =
    goal.forecastDate === null
      ? t(`planning.goals.projection.answer.${goal.overdue ? "nonePassed" : "none"}`, {
          collected: money(goal.collected),
          target: money(goal.target),
          date: dayWithYear(locale, goal.targetDate),
        })
      : t(`planning.goals.projection.answer.${goal.forecastDate <= goal.targetDate ? "onTime" : "late"}`, {
          target: money(goal.target),
          forecast: dayWithYear(locale, goal.forecastDate),
          date: dayWithYear(locale, goal.targetDate),
        });
  return (
    <section className="goal-projection" aria-labelledby="goal-projection-title">
      <div className="goal-projection-head">
        <h3 id="goal-projection-title">{t("planning.goals.projection.title")}</h3>
        {/* DS-01@PoC FR27: only «Лінії» is built; «Стовпчики» stands greyed in the menu. */}
        <ChartViewButton views={["lines", "bars"]} />
      </div>
      <p className="goal-projection-answer">{answer}</p>
      <LineChart
        label={t("planning.goals.projection.label", { name: goal.name })}
        series={series}
        currency={goal.target.currency}
        height={260}
        forecast={{ today: asOf(goal, today), style: "dotted", legend: false }}
      />
    </section>
  );
}
