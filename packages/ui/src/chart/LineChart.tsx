import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  formatDate,
  formatLocaleOf,
  formatNumber,
  formatPercent,
  useI18n,
  type Locale,
} from "@willowsum/i18n";
import {
  chooseStep,
  subDecimal,
  signOf,
  dayNumber,
  goalProgressColour,
  niceScale,
  percentChange,
  stepEnd,
  stepStart,
  toNumber,
  type TimeStep,
} from "./math.ts";
import { formatCompactNumber } from "../amount/compact.ts";
import { TruncatedText } from "../tooltip/Tooltip.tsx";
import {
  ChangeCell,
  ChartAlternative,
  ChartShell,
  InvalidChart,
  MarkerShapeSvg,
  allDecimal,
  Swatch,
  labelWidth,
  TipTable,
  money,
  placeTip,
  tipStyle,
  LegendButton,
  toneVar,
  useChartWidth,
  wholeMoney,
  type ChartStateProps,
  type ChartColour,
  type ChartTone,
  type MarkerShape,
  type TipRow,
} from "./shared.tsx";

export interface LinePoint {
  /** `YYYY-MM-DD`. */
  date: string;
  /** A decimal amount. */
  value: string;
}

export interface LineSeries {
  id: string;
  name: string;
  points: readonly LinePoint[];
  /** `step` (default): the value holds between events and jumps on the date of the next one; `linear`: a straight segment (a price). */
  shape?: "step" | "linear";
  /** Overrides the colour of the style of 1–3 series or the highlighted line of 4 and more. */
  tone?: ChartTone;
  goodWhen?: "up" | "down";
  /**
   * DS-17@PoC FR 2: the plan curve beside a forecast (the budget pace chart) — dashed 4 / 4 in `chart-reference` with a
   * square, and never split into an actual and a forecast part.
   */
  plan?: boolean;
  /** The legend shows the value the line ends with and its date, not the value on today (a goal's forecast). */
  legendEnd?: boolean;
}

/** A mark on the time axis («Взято кредит»); the details are in the tooltip. */
export interface ChartEvent {
  id: string;
  date: string;
  label: string;
  detail?: string;
}

export interface LineChartProps extends ChartStateProps {
  label: string;
  series: readonly LineSeries[];
  currency: string;
  height?: number;
  width?: number;
  /** The area under the first series in `brand-2` at 14 %. */
  area?: boolean;
  /** A goal: a dashed reference line with its label; used for goals only. */
  target?: { value: string; label: string };
  events?: readonly ChartEvent[];
  /**
   * CHT-01 FR 7: `signed` shows the change in the tooltip as an amount and a percent that carry their sign, without an
   * arrow; `arrow` (default) as «▲ amount · percent» without signs.
   */
  changeFormat?: "arrow" | "signed";
  /**
   * CHT-01 FR 10: the summary row under the chart «Зміна за <період>»: per series the value on the last date, and the change
   * from its first value in the chart, in the amount and in percent with the `delta` mark («р/р»).
   */
  summary?: { period: string; delta: string };
  /**
   * `false`: no legend beside or under the plot, for one series the screen already names and totals (the balance chart of
   * S-053, GRID-02@PoC FR 16, canvas PocMoneyAccount); the plot takes the whole width. 1–3 series only.
   */
  legend?: boolean;
  /**
   * DS-17@PoC FR 1, FR 2: points dated after `today` are a forecast. The actual part of every line is solid and the
   * forecast part dashed 7 / 5 in the series' colour; `dotted` (the budget pace chart, where a dashed plan line is
   * beside it) draws it dotted 1 / 5 in `brand` with a diamond. A vertical «Сьогодні» marker separates the two.
   * `legend: false` leaves out the legend's «Прогноз» entry, for a chart whose forecast is a series with its own name
   * (the goal chart's «Прогноз за темпом»).
   */
  forecast?: { today: string; style?: "dashed" | "dotted"; legend?: boolean };
  /** The highlighted line for 4 and more series (the first by default). */
  selectedId?: string;
  onSelect?: (id: string) => void;
}

interface Style {
  tone: ChartColour;
  width: number;
  dash?: readonly [number, number];
  marker: MarkerShape;
}

/** The line width of design v1; design v2 draws a line of this width at `chart-line`. */
const LINE_WIDTH = 2.4;
/** CMP-42: three styles for 1–3 series — solid with a circle, dashed 7 / 5 with a square, dotted 1 / 5 with a diamond. */
const STYLES: readonly Style[] = [
  { tone: "brand-2", width: 2.4, marker: "circle" },
  { tone: "ink-muted", width: 2.4, dash: [7, 5], marker: "square" },
  { tone: "brand", width: 2.4, dash: [1, 5], marker: "diamond" },
];
/** DS-17@PoC FR 1, FR 2: the forecast part of a line. */
const FORECAST_DASH: readonly [number, number] = [7, 5];
const FORECAST_DOTS: readonly [number, number] = [1, 5];
const PLAN_STYLE: Style = { tone: "chart-reference", width: 2, dash: [4, 4], marker: "square" };
const PAD = { top: 16, right: 64, bottom: 28, left: 12 } as const;
const INSET = 12;
const WIDE = 520;
const LEGEND_WIDTH = 220;
const DOTS_UP_TO = 60;

interface Bucket {
  end: string;
  x: number;
}

function stepTitle(locale: Locale, step: TimeStep, end: string, t: (k: never, p?: never) => string): string {
  const fmt = (options: Intl.DateTimeFormatOptions, date: string) =>
    new Intl.DateTimeFormat(formatLocaleOf(locale), { ...options, timeZone: "UTC" })
      .format(new Date(`${date}T00:00:00Z`))
      .replace(/\s*р\.$/, "");
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const tr = t as unknown as (k: string, p?: Record<string, string>) => string;
  switch (step) {
    case "event":
      return formatDate(locale, end);
    case "day":
      return fmt({ day: "numeric", month: "long", year: "numeric" }, end);
    case "week": {
      const start = stepStart(end, "week");
      return tr("chart.step.week", {
        from: fmt(
          { day: "numeric", month: start.slice(5, 7) === end.slice(5, 7) ? undefined : "long" },
          start,
        ),
        to: fmt({ day: "numeric", month: "long", year: "numeric" }, end),
      });
    }
    case "month":
      return cap(fmt({ month: "long", year: "numeric" }, end));
    case "quarter":
      return tr("chart.step.quarter", {
        quarter: String(Math.floor((Number(end.slice(5, 7)) - 1) / 3) + 1),
        year: end.slice(0, 4),
      });
    case "year":
      return end.slice(0, 4);
  }
}

/** «30 квітня 2026» (uk), «30 April 2026» (en). */
function longDate(locale: Locale, date: string): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/\s*р\.$/, "");
}

/** «16 серпня» (uk), «16 August» (en): the date of the end of a step in the tooltip head. */
function dayMonth(locale: Locale, date: string): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

function axisLabel(locale: Locale, step: TimeStep, end: string, withYear = false): string {
  const fmt = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(formatLocaleOf(locale), { ...options, timeZone: "UTC" })
      .format(new Date(`${end}T00:00:00Z`))
      .replace(/\s*р\.$/, "");
  if (step === "year") return end.slice(0, 4);
  const year: Intl.DateTimeFormatOptions = withYear ? { year: "numeric" } : {};
  if (step === "quarter" || step === "month") {
    if (withYear || end.slice(5, 7) !== "12") return fmt({ month: "short", ...year });
    // A December label of a one-year axis is written as it always was.
    return new Intl.DateTimeFormat(formatLocaleOf(locale), {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${end}T00:00:00Z`));
  }
  return fmt({ day: "numeric", month: "short", ...year });
}

/** The space two neighbouring date labels of the time axis keep between them. */
const AXIS_GAP = 8;

/**
 * The dates of the time axis that fit: the last one (the newest date) first, then the first one, then the rest from the
 * newest back; a label that would be printed over one already kept is left out.
 */
function apart<T extends { x: number; text: string }>(labels: readonly T[]): T[] {
  const kept: T[] = [];
  const order = [...labels.slice(-1), ...labels.slice(0, 1), ...labels.slice(1, -1).reverse()];
  for (const l of order)
    if (kept.every((k) => Math.abs(k.x - l.x) >= (labelWidth(k.text) + labelWidth(l.text)) / 2 + AXIS_GAP))
      kept.push(l);
  return labels.filter((l) => kept.includes(l));
}

/**
 * UX guide 19.2: on an axis of more than one calendar year the first label and the first label of each new year name the
 * year. A year makes a label wider, so the labels are measured again with it; a label with a year never starts left of the
 * plot. An axis of one year is left as it is.
 */
function timeAxis(
  locale: Locale,
  step: TimeStep,
  ticks: readonly { end: string; x: number }[],
): { end: string; x: number; text: string }[] {
  const oneYear = ticks[0]?.end.slice(0, 4) === ticks.at(-1)?.end.slice(0, 4);
  const dated = new Set<string>();
  for (;;) {
    const kept = apart(
      ticks.map((b) => {
        const text = axisLabel(locale, step, b.end, dated.has(b.end));
        return { end: b.end, text, x: dated.has(b.end) ? Math.max(b.x, labelWidth(text) / 2) : b.x };
      }),
    );
    if (oneYear || step === "year") return kept;
    // Only grows, so the loop ends.
    const missing = kept.filter(
      (l, i) => l.end.slice(0, 4) !== kept[i - 1]?.end.slice(0, 4) && !dated.has(l.end),
    );
    if (missing.length === 0) return kept;
    for (const l of missing) dated.add(l.end);
  }
}

/**
 * CMP-42@PoC: lines of one or more measures in time on one value axis (CHT-00, DS-15, DS-16). The time step is chosen
 * on its own — the finest of event, day, week, month, quarter, year with at most about 120 points — and each series
 * keeps its last value of a step; lines are steps unless a series says `linear`; the scale is adaptive, not tied to
 * zero (10 % of the range on each side, round ticks) and labelled on the right. 1–3 series differ by line style and
 * marker, 4 and more are grey with one highlighted from a legend of radio buttons. Hover or focus on a step shows a
 * dotted line, a marker on every series and a table «на <дата> · Δ · %»; arrows move the step and Esc closes it.
 * One point is a dot and a value without a line. No animation.
 */
export function LineChart(props: LineChartProps) {
  const values = [
    ...props.series.flatMap((s) => s.points.map((p) => p.value)),
    ...(props.target ? [props.target.value] : []),
  ];
  if (!allDecimal(values)) return <InvalidChart height={props.height ?? 300} />;
  return <LineChartView {...props} />;
}

function LineChartView({
  label,
  series,
  currency,
  height = 300,
  width: fallbackWidth,
  area = false,
  target,
  events = [],
  changeFormat = "arrow",
  summary,
  legend: withLegend = true,
  forecast,
  selectedId,
  onSelect,
  alternativeTable = true,
  ...stateProps
}: LineChartProps) {
  const { t, locale } = useI18n();
  const tipId = useId();
  const areaId = `ws-chart-area-${useId().replace(/:/g, "")}`;
  const forecastId = useId();
  const box = useRef<HTMLDivElement>(null);
  const measured = useChartWidth(box, fallbackWidth ?? 640);
  const [pick, setPick] = useState<string | undefined>(undefined);
  const [active, setActive] = useState<number | null>(null);
  const [eventTip, setEventTip] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const many = series.length > 3;
  const showLegend = withLegend || many;
  const highlighted = selectedId ?? pick ?? series[0]?.id;
  const wide = measured > WIDE;
  const plotWidth = wide && showLegend ? measured - LEGEND_WIDTH - 16 : measured;
  const plotW = Math.max(0, plotWidth - PAD.left - PAD.right);
  const top = PAD.top;
  const bottom = height - PAD.bottom;

  const model = useMemo(() => {
    const dates = series.flatMap((s) => s.points.map((p) => p.date));
    const step = chooseStep(dates);
    const ends = [...new Set(dates.map((d) => stepEnd(d, step)))].sort();
    const first = ends[0] ? dayNumber(ends[0]) : 0;
    const last = ends.length ? dayNumber(ends[ends.length - 1] ?? "") : 0;
    const span = last - first;
    const xOf = (end: string) =>
      PAD.left + (span === 0 ? plotW / 2 : INSET + ((dayNumber(end) - first) / span) * (plotW - 2 * INSET));
    const buckets: Bucket[] = ends.map((end) => ({ end, x: xOf(end) }));
    // The last value of each series in each step; before the first event of a series there is none.
    // DS-17: a step is a forecast when the point that sets it is dated after today; a carried value keeps its kind.
    const ahead: boolean[][] = [];
    const values = series.map((s) => {
      const sorted = [...s.points].sort((a, b) => (a.date < b.date ? -1 : 1));
      const own = new Map<string, { value: string; ahead: boolean }>();
      for (const p of sorted)
        own.set(stepEnd(p.date, step), {
          value: p.value,
          ahead: forecast !== undefined && !s.plan && p.date > forecast.today,
        });
      let carried: string | null = null;
      let late = false;
      const flags: boolean[] = [];
      // DS-17 FR 1, FR 2: past today an actual value is never carried as a solid line. It bridges, as forecast, to the
      // series' next forecast point, or the line ends at today when the series has no forecast.
      const todayEnd = forecast && !s.plan ? stepEnd(forecast.today, step) : null;
      const hasForecast = forecast !== undefined && !s.plan && sorted.some((p) => p.date > forecast.today);
      // A `legendEnd` line stops on its own last date: its end marker stands there, not at the end of the axis.
      const last = s.legendEnd ? sorted.at(-1) : undefined;
      const ownEnd = last ? stepEnd(last.date, step) : null;
      const row = ends.map((end) => {
        const hit = own.get(end);
        if (hit) {
          carried = hit.value;
          late = hit.ahead;
        } else if (ownEnd !== null && end > ownEnd) {
          carried = null;
        } else if (todayEnd !== null && carried !== null && !late && end > todayEnd) {
          if (hasForecast) late = true;
          else carried = null;
        }
        flags.push(carried !== null && late);
        return carried;
      });
      ahead.push(flags);
      return row;
    });
    const all = [
      ...values.flatMap((v) => v.filter((x): x is string => x !== null).map(toNumber)),
      ...(target ? [toNumber(target.value)] : []),
    ];
    return {
      step,
      buckets,
      values,
      ahead,
      scale: niceScale(all, false),
      xOf,
      firstDay: first,
      lastDay: last,
    };
  }, [series, target, plotW, forecast]);

  const { step, buckets, values, ahead, scale, xOf } = model;
  const y = (v: number) => bottom - ((v - scale.min) / (scale.max - scale.min)) * (bottom - top);
  const styleOf = (s: LineSeries, i: number): Style => {
    if (many) {
      const on = s.id === highlighted;
      return on
        ? { tone: s.tone ?? "brand-2", width: 3, marker: "circle" }
        : { tone: "border-control", width: 1.5, marker: "circle" };
    }
    if (s.plan) return PLAN_STYLE;
    const own = STYLES[i] ?? STYLES[0]!;
    // DS-16 FR 15: on a goal chart the progress line has the colour of the goal scale at the fill percent.
    if (target && i === 0 && !s.tone) {
      const last = [...s.points].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1);
      const goal = toNumber(target.value);
      const colour = goalProgressColour(last && goal > 0 ? (toNumber(last.value) / goal) * 100 : 0);
      return { ...own, tone: colour };
    }
    // DS-17 FR 1: with a forecast a dash means a forecast, so the actual part of every line is solid.
    const base: Style = forecast ? { tone: own.tone, width: own.width, marker: own.marker } : own;
    return s.tone ? { ...base, tone: s.tone } : base;
  };
  const dotted = forecast?.style === "dotted";
  /** DS-17 FR 1, FR 2: the forecast part of a line in the style of `st`. */
  const forecastStyle = (st: Style): Style =>
    dotted
      ? { tone: "brand", width: st.width, dash: FORECAST_DOTS, marker: "diamond" }
      : { ...st, dash: FORECAST_DASH };

  const pathOf = (s: LineSeries, vals: (string | null)[]): string => {
    const pts = vals.map((v, k) => (v === null ? null : { x: buckets[k]?.x ?? 0, y: y(toNumber(v)) }));
    let d = "";
    let pen = false;
    for (const p of pts) {
      if (!p) {
        pen = false;
        continue;
      }
      if (!pen) d += `M${p.x} ${p.y}`;
      else if ((s.shape ?? "step") === "step") d += `H${p.x}V${p.y}`;
      else d += `L${p.x} ${p.y}`;
      pen = true;
    }
    return d;
  };

  const rows = (k: number): TipRow[] =>
    series.map((s, i) => {
      const st = styleOf(s, i);
      return {
        key: s.id,
        kind: "line" as const,
        name: s.name,
        tone: st.tone,
        dash: st.dash,
        marker: st.marker,
        value: values[i]?.[k] ?? null,
        previous: k > 0 ? (values[i]?.[k - 1] ?? null) : null,
        goodWhen: s.goodWhen,
      };
    });

  const nearest = (clientX: number, rect: DOMRect): number => {
    if (!buckets.length) return 0;
    const x = clientX - rect.left;
    let best = 0;
    buckets.forEach((b, k) => {
      if (Math.abs(b.x - x) < Math.abs((buckets[best]?.x ?? 0) - x)) best = k;
    });
    return best;
  };
  const move = (event: PointerEvent<SVGRectElement>) => {
    const next = nearest(
      event.clientX,
      event.currentTarget.ownerSVGElement?.getBoundingClientRect() ??
        event.currentTarget.getBoundingClientRect(),
    );
    if (next !== active) setDismissed(false);
    setActive(next);
    setEventTip(null);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setDismissed(true);
      setEventTip(null);
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      setDismissed(false);
      setActive((a) => {
        const next =
          (a ?? (event.key === "ArrowRight" ? -1 : buckets.length)) + (event.key === "ArrowRight" ? 1 : -1);
        return Math.max(0, Math.min(buckets.length - 1, next));
      });
    }
  };

  const tickLabel = (v: number): string => {
    const text = String(Math.round(v * 100) / 100);
    return formatCompactNumber({ value: text, locale, axis: true }) ?? formatNumber(locale, text);
  };
  const periodWord =
    step === "event"
      ? t("chart.tooltip.deltaEvent")
      : t("chart.tooltip.delta", { period: t(`delta.period.${step}` as "delta.period.day") });
  const open = active !== null && !dismissed && buckets[active] !== undefined;
  const activeBucket = active !== null ? buckets[active] : undefined;
  const endOf = (s: LineSeries) =>
    s.legendEnd ? [...s.points].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1) : undefined;
  const lastValues = series.map((s, i) => {
    const end = endOf(s);
    if (end) return end.value;
    const arr = values[i] ?? [];
    // DS-17: the legend shows the value on today, not the end of the forecast.
    for (let k = arr.length - 1; k >= 0; k--) if (arr[k] != null && !ahead[i]?.[k]) return arr[k] ?? null;
    for (let k = arr.length - 1; k >= 0; k--) if (arr[k] != null) return arr[k] ?? null;
    return null;
  });
  const hasDots = buckets.length <= DOTS_UP_TO;
  const zeroVisible = scale.min < 0 && scale.max > 0;
  // DS-15 EC 2: every value is zero: the zero line is drawn and a text summary says nothing changed.
  const flat =
    values.length > 0 &&
    values.every((v) => v.every((x) => x === null || toNumber(x) === 0)) &&
    values.some((v) => v.some((x) => x !== null));
  // DS-17 FR 2: the «Сьогодні» marker at today's date, kept inside the time axis.
  const todayX =
    forecast && buckets.length > 0
      ? xOf(
          dayNumber(forecast.today) < model.firstDay
            ? (buckets[0]?.end ?? forecast.today)
            : dayNumber(forecast.today) > model.lastDay
              ? (buckets[buckets.length - 1]?.end ?? forecast.today)
              : forecast.today,
        )
      : null;
  const tickEvery = Math.max(1, Math.ceil(buckets.length / Math.max(1, Math.floor(plotW / 70))));

  const timeLabels = timeAxis(
    locale,
    step,
    buckets.filter((_b, k) => k % tickEvery === 0),
  );

  const legendItems = series.map((s, i) => ({ s, st: styleOf(s, i), i }));
  const legend = many ? (
    <div
      role="radiogroup"
      aria-label={t("chart.legend.group")}
      className="ws-chart-legend ws-chart-legend--list"
    >
      {legendItems.map(({ s, st, i }) => (
        <LegendButton
          key={s.id}
          name={s.name}
          checked={s.id === highlighted}
          onChoose={() => {
            setPick(s.id);
            onSelect?.(s.id);
          }}
          value={
            lastValues[i] != null ? (
              <b className="ws-tabular">{money(locale, lastValues[i] ?? "0", currency)}</b>
            ) : null
          }
        >
          <Swatch kind="line" tone={st.tone} marker={st.marker} />
        </LegendButton>
      ))}
    </div>
  ) : (
    <ul className="ws-chart-legend">
      {legendItems.map(({ s, st, i }) => {
        const end = endOf(s);
        const value =
          lastValues[i] != null ? (
            <b className="ws-tabular">{money(locale, lastValues[i] ?? "0", currency)}</b>
          ) : null;
        return (
          <li
            key={s.id}
            className={end ? "ws-chart-legend-item ws-chart-legend-item--dated" : "ws-chart-legend-item"}
          >
            <Swatch kind="line" tone={st.tone} dash={st.dash} marker={st.marker} />
            <TruncatedText text={s.name} className="ws-muted" />
            {end ? (
              <span>
                {value}{" "}
                <span className="ws-muted">
                  {t("chart.legend.onDate", { date: longDate(locale, end.date) })}
                </span>
              </span>
            ) : (
              value
            )}
          </li>
        );
      })}
      {forecast && forecast.legend !== false ? (
        <li className="ws-chart-legend-item ws-chart-legend-item--forecast">
          <Swatch
            kind="line"
            tone={dotted ? "brand" : "ink-muted"}
            dash={dotted ? FORECAST_DOTS : FORECAST_DASH}
            marker={dotted ? "diamond" : null}
          />
          <span className="ws-muted">{t("chart.forecast.legend")}</span>
        </li>
      ) : null}
    </ul>
  );

  const empty = buckets.length === 0;
  // CHT-01 FR 6: events in one step are one mark with a counter.
  const eventGroups = useMemo(() => {
    const groups = new Map<string, ChartEvent[]>();
    for (const e of [...events].sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const key = stepEnd(e.date, step);
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    return [...groups.entries()].map(([end, list]) => ({ end, list }));
  }, [events, step]);
  const shownGroup = eventGroups.find((g) => g.end === eventTip);
  const altId = useId();
  // CHT-01 FR 11: the text summary names the measure, the period, and per series the first and last value and the change;
  // the table has «Дата», a column per series and a column of events.
  const signed = (v: string) => `${signOf(v) > 0 ? "+" : ""}${money(locale, v, currency)}`;
  const alt = empty
    ? null
    : {
        summary: t("chart.alt.summary", {
          label,
          from: longDate(locale, buckets[0]?.end ?? ""),
          to: longDate(locale, buckets[buckets.length - 1]?.end ?? ""),
          items: series
            .map((s, i) => {
              const arr = (values[i] ?? []).filter((v): v is string => v != null);
              const start = arr[0];
              const end = arr.at(-1);
              if (start === undefined || end === undefined)
                return t("chart.alt.item", { name: s.name, start: "—", end: "—", change: "—" });
              return t("chart.alt.item", {
                name: s.name,
                start: money(locale, start, currency),
                end: money(locale, end, currency),
                change: signed(subDecimal(end, start)),
              });
            })
            .join(" "),
        }),
        rows: buckets.map((b, k) => [
          formatDate(locale, b.end),
          ...series.map((_s, i) => {
            const v = values[i]?.[k];
            return v == null ? t("chart.dash") : money(locale, v, currency);
          }),
          (eventGroups.find((g) => g.end === b.end)?.list ?? []).map((e) => e.label).join(", "),
        ]),
      };

  return (
    <div className={`ws-chart${wide ? " ws-chart--wide" : ""}`} ref={box} data-chart="line" onKeyDown={onKey}>
      <ChartShell height={height} empty={empty} {...stateProps}>
        <div className="ws-chart-layout">
          <div className="ws-chart-plot" style={{ height, width: plotWidth }}>
            <svg
              width={plotWidth}
              height={height}
              role="group"
              aria-label={label}
              aria-describedby={
                [open ? tipId : null, alt ? altId : null, forecast && !empty ? forecastId : null]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              tabIndex={0}
              className="ws-chart-svg"
              onFocus={(e) => {
                if (e.target === e.currentTarget) setActive((a) => a ?? buckets.length - 1);
              }}
              onBlur={(e) => {
                if (e.target === e.currentTarget) setActive(null);
              }}
            >
              {forecast && !empty ? (
                <desc id={forecastId}>
                  {t(dotted ? "chart.forecast.descDotted" : "chart.forecast.desc", {
                    date: longDate(locale, forecast.today),
                  })}
                </desc>
              ) : null}
              {scale.ticks.map((tick) => (
                <g key={tick}>
                  <line
                    x1={PAD.left}
                    x2={PAD.left + plotW}
                    y1={y(tick)}
                    y2={y(tick)}
                    className="ws-chart-grid"
                  />
                  <text x={PAD.left + plotW + 8} y={y(tick) + 4} className="ws-chart-axis ws-tabular">
                    {tickLabel(tick)}
                  </text>
                </g>
              ))}
              {zeroVisible || flat ? (
                <line x1={PAD.left} x2={PAD.left + plotW} y1={y(0)} y2={y(0)} className="ws-chart-zero" />
              ) : null}
              {timeLabels.map((l) => (
                <text key={l.end} x={l.x} y={height - 8} textAnchor="middle" className="ws-chart-axis">
                  {l.text}
                </text>
              ))}
              {area && series[0] && values[0] ? (
                <>
                  {/* DS-16@ds FR 11: in design v2 the fill is `chart-area` (a gradient 18 % → 2 %), drawn through the
                      custom property `--ws-chart-area-fill`; design v1 keeps the flat fill. */}
                  <defs>
                    <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0"
                        style={{
                          stopColor: "var(--ws-chart-cat-1)",
                          stopOpacity: "var(--ws-chart-area-top)",
                        }}
                      />
                      <stop
                        offset="1"
                        style={{
                          stopColor: "var(--ws-chart-cat-1)",
                          stopOpacity: "var(--ws-chart-area-bottom)",
                        }}
                      />
                    </linearGradient>
                  </defs>
                  <path
                    className="ws-chart-area"
                    style={{ ["--ws-chart-area-fill" as string]: `url(#${areaId})` }}
                    d={`${pathOf(series[0], values[0])}V${bottom}H${
                      buckets[
                        Math.max(
                          0,
                          (values[0] ?? []).findIndex((v) => v !== null),
                        )
                      ]?.x ?? 0
                    }Z`}
                    fill={toneVar("brand-2")}
                    fillOpacity="var(--ws-chart-area-opacity)"
                    stroke="none"
                  />
                </>
              ) : null}
              {target ? (
                <g>
                  <line
                    x1={PAD.left}
                    x2={PAD.left + plotW}
                    y1={y(toNumber(target.value))}
                    y2={y(toNumber(target.value))}
                    stroke="var(--ws-chart-reference)"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                  />
                  <text
                    x={PAD.left + plotW}
                    y={y(toNumber(target.value)) - 6}
                    textAnchor="end"
                    className="ws-chart-target"
                  >
                    {target.label}
                  </text>
                </g>
              ) : null}
              {todayX !== null && forecast ? (
                <g
                  role="img"
                  aria-label={t("chart.today.aria", { date: longDate(locale, forecast.today) })}
                  className="ws-chart-today"
                >
                  <line
                    x1={todayX}
                    x2={todayX}
                    y1={top}
                    y2={bottom}
                    stroke="var(--ws-ink-muted)"
                    strokeWidth={1}
                  />
                  <text x={todayX + 4} y={top - 4} className="ws-chart-event-label">
                    {t("chart.today")}
                  </text>
                </g>
              ) : null}
              {legendItems
                .slice()
                .sort((a, b) => Number(a.s.id === highlighted) - Number(b.s.id === highlighted))
                .map(({ s, st, i }) => {
                  const vals = values[i] ?? [];
                  const late = ahead[i] ?? [];
                  const defined = vals.filter((v) => v !== null).length;
                  const lastK = vals.map((v) => v !== null).lastIndexOf(true);
                  const fst = forecastStyle(st);
                  const styleAt = (k: number) => (late[k] ? fst : st);
                  const draw = (d: string, ls: Style, kind?: "actual" | "forecast") => (
                    <path
                      key={kind ?? "line"}
                      className="ws-chart-line"
                      data-tone={ls.tone}
                      data-weight={ls.width === LINE_WIDTH ? "line" : undefined}
                      data-part={kind}
                      d={d}
                      fill="none"
                      stroke={toneVar(ls.tone)}
                      strokeWidth={ls.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={ls.dash ? ls.dash.join(" ") : undefined}
                    />
                  );
                  // DS-17 FR 1: the actual part up to today, then the forecast from the last actual point on.
                  const lastActual = late.map((f, k) => !f && vals[k] !== null).lastIndexOf(true);
                  const actualVals = vals.map((v, k) => (late[k] ? null : v));
                  const forecastVals = vals.map((v, k) => (late[k] || k === lastActual ? v : null));
                  const actualCount = actualVals.filter((v) => v !== null).length;
                  const forecastCount = late.filter(Boolean).length;
                  const lastStyle = styleAt(lastK);
                  return (
                    <g key={s.id} data-series={s.id}>
                      {defined > 1 && (!forecast || s.plan) ? draw(pathOf(s, vals), st) : null}
                      {defined > 1 &&
                      forecast &&
                      !s.plan &&
                      actualCount > 0 &&
                      (actualCount > 1 || forecastCount === 0)
                        ? draw(pathOf(s, actualVals), st, "actual")
                        : null}
                      {defined > 1 && forecast && forecastCount > 0
                        ? draw(pathOf(s, forecastVals), fst, "forecast")
                        : null}
                      {hasDots
                        ? vals.map((v, k) =>
                            v !== null && k !== lastK ? (
                              <circle
                                key={k}
                                className="ws-chart-step-dot"
                                data-tone={styleAt(k).tone}
                                cx={buckets[k]?.x}
                                cy={y(toNumber(v))}
                                r={2.5}
                                fill={toneVar(styleAt(k).tone)}
                              />
                            ) : null,
                          )
                        : null}
                      {lastK >= 0 && (!many || s.id === highlighted) ? (
                        <MarkerShapeSvg
                          shape={lastStyle.marker}
                          x={buckets[lastK]?.x ?? 0}
                          y={y(toNumber(vals[lastK] ?? "0"))}
                          size={10}
                          color={toneVar(lastStyle.tone)}
                          outline="var(--ws-surface-200)"
                          outlineWidth={2}
                          tone={lastStyle.tone}
                          className="ws-chart-marker-last"
                        />
                      ) : lastK >= 0 ? (
                        <circle
                          className="ws-chart-marker-minor"
                          cx={buckets[lastK]?.x}
                          cy={y(toNumber(vals[lastK] ?? "0"))}
                          r={2.5}
                          fill={toneVar(lastStyle.tone)}
                        />
                      ) : null}
                    </g>
                  );
                })}
              <rect
                x={PAD.left}
                y={top}
                width={plotW}
                height={bottom - top}
                fill="transparent"
                onPointerMove={move}
                onPointerLeave={() => setActive(null)}
              />
              {open && activeBucket ? (
                <g aria-hidden="true">
                  <line
                    x1={activeBucket.x}
                    x2={activeBucket.x}
                    y1={top}
                    y2={bottom}
                    className="ws-chart-cursor"
                  />
                  {legendItems.map(({ s, st, i }) => {
                    const v = values[i]?.[active ?? 0];
                    return v != null ? (
                      <g key={s.id}>
                        <MarkerShapeSvg
                          shape={st.marker}
                          x={activeBucket.x}
                          y={y(toNumber(v))}
                          size={8}
                          color={toneVar(st.tone)}
                          outline="var(--ws-surface-200)"
                          tone={st.tone}
                          className="ws-chart-marker-point ws-chart-marker-v1"
                        />
                        {/* DS-16@ds item 11, Q-108: design v2 shows the step point as a circle of `chart-point` on every series. */}
                        <circle
                          className="ws-chart-marker-point ws-chart-marker-v2"
                          data-tone={st.tone}
                          cx={activeBucket.x}
                          cy={y(toNumber(v))}
                          r={5}
                          fill={toneVar(st.tone)}
                        />
                      </g>
                    ) : null;
                  })}
                </g>
              ) : null}
              {eventGroups.map(({ end, list }, k) => {
                const e = list[0]!;
                const day = dayNumber(end);
                if (day < model.firstDay || day > model.lastDay) return null;
                const x = xOf(end);
                const name = list
                  .map((item) =>
                    item.detail
                      ? `${item.label}, ${formatDate(locale, item.date)}, ${item.detail}`
                      : `${item.label}, ${formatDate(locale, item.date)}`,
                  )
                  .join("; ");
                return (
                  <g
                    key={end}
                    role="img"
                    tabIndex={0}
                    aria-label={name}
                    className="ws-chart-event"
                    onFocus={() => {
                      setEventTip(end);
                      setActive(null);
                    }}
                    onBlur={() => setEventTip(null)}
                    onPointerEnter={() => {
                      setEventTip(end);
                      setActive(null);
                    }}
                    onPointerLeave={() => setEventTip(null)}
                  >
                    <line
                      x1={x}
                      x2={x}
                      y1={bottom}
                      y2={bottom + 6}
                      stroke="var(--ws-ink-muted)"
                      strokeWidth={1}
                    />
                    <path
                      d={`M${x} ${bottom - 5}L${x + 5} ${bottom}L${x} ${bottom + 5}L${x - 5} ${bottom}Z`}
                      fill="var(--ws-ink-muted)"
                      stroke="var(--ws-surface-200)"
                      strokeWidth={1.5}
                    />
                    <text
                      x={x}
                      y={top + 10 + (k % 2) * 14}
                      textAnchor="middle"
                      className="ws-chart-event-label"
                    >
                      {e.label}
                      {list.length > 1 ? ` · ${list.length}` : ""}
                    </text>
                  </g>
                );
              })}
            </svg>
            {open && activeBucket && active !== null
              ? (() => {
                  const place = placeTip(
                    activeBucket.x,
                    plotWidth,
                    330,
                    top,
                    height,
                    56 + 22 * series.length,
                  );
                  const end = activeBucket.end;
                  return (
                    <TipTable
                      id={tipId}
                      title={stepTitle(locale, step, end, t as never)}
                      rows={rows(active)}
                      currency={currency}
                      withChange
                      signed={changeFormat === "signed"}
                      columns={{
                        value: t("chart.tooltip.on", { date: dayMonth(locale, end) }),
                        change: periodWord,
                        percent: t("chart.tooltip.percent"),
                      }}
                      percentOf={(row) => {
                        if (row.value === null || row.previous === null) return null;
                        if (changeFormat === "signed") {
                          const q = percentChange(row.value, row.previous, 2);
                          if (q === null || Number(q) === 0) return null;
                          return `${q.startsWith("-") ? "−" : "+"}${formatNumber(locale, q.replace("-", ""))}`;
                        }
                        const p = percentChange(row.value, row.previous);
                        return p === null ? null : formatNumber(locale, p.replace("-", ""));
                      }}
                      style={tipStyle(place, activeBucket.x, plotWidth, 330)}
                    />
                  );
                })()
              : null}
            {shownGroup ? (
              <div
                role="tooltip"
                id={tipId}
                className="ws-chart-tip"
                style={{
                  left: Math.min(Math.max(0, xOf(shownGroup.end) - 120), Math.max(0, plotWidth - 260)),
                  top: bottom - 80,
                }}
              >
                {shownGroup.list.map((item) => (
                  <div key={item.id}>
                    <div className="ws-chart-tip-title">{item.label}</div>
                    <div className="ws-muted">{formatDate(locale, item.date)}</div>
                    {item.detail ? <div>{item.detail}</div> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {showLegend ? legend : null}
        </div>
        {alt ? (
          <ChartAlternative
            table={alternativeTable}
            id={altId}
            summary={alt.summary}
            caption={t("chart.alt.caption", { label })}
            head={[t("chart.alt.date"), ...series.map((s) => s.name), t("chart.alt.events")]}
            rows={alt.rows}
          />
        ) : null}
        {flat ? (
          <p className="ws-chart-flat ws-muted" role="status">
            {t("chart.flat")}
          </p>
        ) : null}
        {summary && !empty ? (
          <div
            className="ws-chart-summary"
            role="group"
            aria-label={t("chart.summary.title", { period: summary.period })}
          >
            <div className="ws-chart-summary-title ws-muted">
              {t("chart.summary.title", { period: summary.period })}
            </div>
            <div className="ws-chart-summary-columns">
              {series.map((s, i) => {
                const arr = (values[i] ?? []).filter((v): v is string => v !== null);
                const now = arr.at(-1) ?? null;
                const base = arr[0] ?? null;
                const st = styleOf(s, i);
                const pct = now !== null && base !== null ? percentChange(now, base) : null;
                return (
                  <div key={s.id} className="ws-chart-summary-column">
                    <div className="ws-chart-summary-name ws-muted">
                      <Swatch
                        kind="line"
                        tone={st.tone}
                        dash={st.dash}
                        marker={st.marker}
                        hatched={false}
                        dotted={false}
                      />
                      {s.name}
                    </div>
                    <b className="ws-tabular">
                      {now === null ? t("chart.dash") : wholeMoney(locale, now, currency)}
                    </b>
                    <div className="ws-tabular">
                      <ChangeCell
                        row={{
                          key: s.id,
                          kind: "line",
                          name: s.name,
                          tone: st.tone,
                          value: now,
                          previous: base,
                          goodWhen: s.goodWhen,
                        }}
                        currency={currency}
                        whole
                        suffix={
                          pct !== null && Number(pct) !== 0 ? (
                            <span>{` · ${formatPercent(locale, pct.replace("-", ""), { digits: 1 })} ${summary.delta}`}</span>
                          ) : null
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </ChartShell>
    </div>
  );
}
