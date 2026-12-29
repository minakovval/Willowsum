import { useI18n } from "@willowsum/i18n";
import { ChartViewButton, LineChart } from "@willowsum/ui";
import type { Goal } from "./model.ts";
import { asOf, projectionSeries } from "./projection.ts";

/** BUD-05@PoC AC 8 (S-137): the chart «Проєкція» under the goal's card — `LineChart` (CMP-42) with the three series,
 * and the view button with the menu of its views in its heading (DS-01@PoC FR27). */
export function GoalProjection({ goal, today }: { goal: Goal; today: string }) {
  const { t } = useI18n();
  const series = projectionSeries(goal, today, {
    collected: t("planning.goals.projection.collected"),
    plan: t("planning.goals.projection.plan"),
    forecast: t("planning.goals.projection.forecast"),
  });
  if (series === null) return null;
  return (
    <section className="goal-projection" aria-labelledby="goal-projection-title">
      <div className="goal-projection-head">
        <h3 id="goal-projection-title">{t("planning.goals.projection.title")}</h3>
        {/* DS-01@PoC FR27: only «Лінії» is built; «Стовпчики» stands greyed in the menu. */}
        <ChartViewButton views={["lines", "bars"]} />
      </div>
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
