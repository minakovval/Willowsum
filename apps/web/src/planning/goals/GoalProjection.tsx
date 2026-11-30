import { useI18n } from "@willowsum/i18n";
import { LineChart } from "@willowsum/ui";
import type { Goal } from "./model.ts";
import { projectionSeries } from "./projection.ts";

/** BUD-05@PoC AC 8 (S-137): the chart «Проєкція» under the goal's card — `LineChart` (CMP-42) with the three series. */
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
      <h3 id="goal-projection-title">{t("planning.goals.projection.title")}</h3>
      <LineChart
        label={t("planning.goals.projection.label", { name: goal.name })}
        series={series}
        currency={goal.target.currency}
        height={260}
      />
    </section>
  );
}
