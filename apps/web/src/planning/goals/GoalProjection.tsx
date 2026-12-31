import { formatMoney, type MessageKey, useI18n } from "@willowsum/i18n";
import { ChartViewButton, LineChart } from "@willowsum/ui";
import type { Goal } from "./model.ts";
import { dayWithYear } from "../../recurring/format.ts";
import { asOf, projectionSeries } from "./projection.ts";

/** The months the API's pace looks at: `PACE_MONTHS` of apps/api/src/modules/goals/domain/goals.ts. */
const PACE_MONTHS = 3;

/** The pace counts from the goal's creation when that is inside its window (`paceWindowStart` of the same file). */
function youngerThanPaceWindow(createdOn: string, today: string): boolean {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m - PACE_MONTHS, 0)).getUTCDate();
  return (
    createdOn > new Date(Date.UTC(y, m - 1 - PACE_MONTHS, Math.min(d, lastDay))).toISOString().slice(0, 10)
  );
}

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
  const day = (iso: string) => dayWithYear(locale, iso);
  const facts = { collected: money(goal.collected), target: money(goal.target), date: day(goal.targetDate) };
  let answer: string;
  if (goal.forecastDate !== null) {
    const verdict = goal.forecastDate <= goal.targetDate ? "onTime" : "late";
    answer = t(`planning.goals.projection.answer.${verdict}`, { ...facts, forecast: day(goal.forecastDate) });
  } else if (goal.pace !== null) {
    // A pace whose date is too far to state (more than 100 years): no reason to give.
    answer = t(`planning.goals.projection.answer.${goal.overdue ? "nonePassed" : "none"}`, facts);
  } else if (youngerThanPaceWindow(goal.createdOn, asOf(goal, today))) {
    answer = t(`planning.goals.projection.answer.${goal.overdue ? "stalledNewPassed" : "stalledNew"}`, facts);
  } else {
    // No pace: nothing net came in during the window — contributions may have been spent again, so the reason is
    // worded as the sum not having grown.
    const base = `planning.goals.projection.answer.${goal.overdue ? "stalledPassed" : "stalled"}` as const;
    const form = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(PACE_MONTHS);
    answer = t(`${base}.${form}` as MessageKey, { ...facts, count: PACE_MONTHS });
  }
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
