import { Decimal } from "@willowsum/domain-kernel";
import type { LineSeries } from "@willowsum/ui";
import type { Goal } from "./model.ts";

/** The names of the three series (BUD-05@PoC AC 8: «Зібрано / План / Прогноз за темпом»). */
export interface ProjectionNames {
  readonly collected: string;
  readonly plan: string;
  readonly forecast: string;
}

/** The day the chart's «Сьогодні» marker stands on: today, and never before the goal was made. */
export function asOf(goal: Goal, today: string): string {
  return today < goal.createdOn ? goal.createdOn : today;
}

/** Whether the goal has a chart: a date after the day it was made, not yet achieved (edge case 2). */
export function canProject(goal: Goal): boolean {
  return goal.targetDate !== null && !goal.achieved && goal.targetDate > goal.createdOn;
}

/**
 * BUD-05@PoC AC 8: the series of the chart «Проєкція» from what `GET /v1/goals` gives (amounts are decimal strings, summed
 * exactly) — «Зібрано» (steps: the start, each contribution and spend, today's collected), «План» (a dashed line from the
 * start to the target on the goal's date) and «Прогноз за темпом» (from today's collected to the target on the forecast
 * date). A goal without a date, an achieved one or one without a currency match has no chart (`null`): the card shows
 * the progress and the pace only (edge case 2).
 */
export function projectionSeries(goal: Goal, today: string, names: ProjectionNames): LineSeries[] | null {
  if (!canProject(goal) || goal.targetDate === null) return null;
  const currency = goal.target.currency;
  const sameCurrency = [
    goal.collected,
    ...goal.contributions.map((c) => c.amount),
    ...goal.spends.map((s) => s.amount),
  ];
  if (sameCurrency.some((m) => m.currency !== currency)) return null;
  const collected = new Decimal(goal.collected.amount);
  const target = new Decimal(goal.target.amount);
  const events = [
    ...goal.contributions.map((c) => ({ date: c.date, change: new Decimal(c.amount.amount) })),
    ...goal.spends.map((s) => ({ date: s.date, change: new Decimal(s.amount.amount).negated() })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  // The start is what remains of the collected sum before the events (an own account has none: its balance is the sum).
  const start = events.reduce((sum, e) => sum.minus(e.change), collected);
  const asOfDay = asOf(goal, today);
  const points: { date: string; value: string }[] = [];
  let running = start;
  if (goal.part.kind !== "account") {
    points.push({ date: goal.createdOn, value: start.toFixed(2) });
    for (const e of events) {
      running = running.plus(e.change);
      points.push({ date: e.date < goal.createdOn ? goal.createdOn : e.date, value: running.toFixed(2) });
    }
  }
  points.push({ date: asOfDay, value: collected.toFixed(2) });
  const forecastOn = goal.forecastDate !== null && goal.forecastDate > asOfDay ? goal.forecastDate : null;
  // `LineChart` keeps a series' last value between the dates it has points on, so a straight line carries a point on every
  // date of the chart (exact decimals on the line between its two ends).
  const dates = [
    ...new Set([...points.map((p) => p.date), goal.createdOn, asOfDay, goal.targetDate, forecastOn ?? ""]),
  ]
    .filter((d) => d !== "")
    .sort();
  const planFrom = goal.part.kind === "account" ? collected : start;
  const line = (from: string, v0: Decimal, to: string, v1: Decimal) =>
    dates
      .filter((d) => d >= from && d <= to)
      .map((d) => ({ date: d, value: along(from, v0, to, v1, d).toFixed(2) }));
  const series: LineSeries[] = [
    { id: "collected", name: names.collected, points, shape: "step" },
    {
      id: "plan",
      name: names.plan,
      shape: "linear",
      plan: true,
      points: line(goal.createdOn, planFrom, goal.targetDate, target),
    },
  ];
  if (forecastOn !== null)
    series.push({
      id: "forecast",
      name: names.forecast,
      shape: "linear",
      legendEnd: true,
      points: line(asOfDay, collected, forecastOn, target),
    });
  return series;
}

const day = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The value on `date` of the straight line from (`from`, `v0`) to (`to`, `v1`). */
function along(from: string, v0: Decimal, to: string, v1: Decimal, date: string): Decimal {
  const span = day(to) - day(from);
  return span <= 0
    ? v1
    : v0.plus(
        v1
          .minus(v0)
          .times(day(date) - day(from))
          .div(span),
      );
}
