import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { formatLocaleOf, formatNumber, useI18n, type Locale } from "@willowsum/i18n";
import { formatCompactNumber } from "../amount/compact.ts";
import { compareDecimal, niceScale, signOf, subDecimal, toNumber } from "./math.ts";
import {
  ChartAlternative,
  ChartShell,
  InvalidChart,
  MarkerShapeSvg,
  Swatch,
  allDecimal,
  labelWidth,
  money,
  placeTip,
  tipStyle,
  toneVar,
  wholeMoney,
  type ChartStateProps,
  type ChartTone,
  type MarkerShape,
} from "./shared.tsx";

/** An opaque plate under a 12 px label whose baseline is at `y`: the lines of the chart end at its edges. */
function LabelPlate({
  x,
  y,
  anchor,
  text,
}: {
  x: number;
  y: number;
  anchor: "middle" | "end";
  text: string;
}) {
  const width = labelWidth(text) + 6;
  return (
    <rect
      className="ws-budget-chart-plate"
      x={anchor === "end" ? x - width + 3 : x - width / 2}
      y={y - 11}
      width={width}
      height={15}
    />
  );
}

/** A planned payment of a day (rent, kindergarten), shown in the tooltip and the table. */
export interface SpendingPayment {
  name: string;
  /** A decimal amount. */
  amount: string;
}

/** One day of the budget period; every amount is cumulative from the first day, as a decimal string. */
export interface SpendingDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** The plan curve: planned mandatory payments on their dates plus the rest of the budget evenly (module «Прогнози»). */
  plan: string;
  /** Actual spending up to this day; only up to today, `null` after it (module «Бюджет»). */
  spent?: string | null;
  /** The forecast, from today to the last day; `null` before today (module «Прогнози»). */
  forecast?: string | null;
  payments?: readonly SpendingPayment[];
}

/** The pace state the module «Прогнози» gives: «У межах плану», «Швидше за план», «Перевитрата». */
export type BudgetPace = "within" | "faster" | "over";

export interface SpendingVsBudgetChartProps extends ChartStateProps {
  /** The accessible name of the plot and the first sentence of the text summary. */
  label: string;
  currency: string;
  /** The budget of the period, a decimal amount. */
  budget: string;
  /** `YYYY-MM-DD`: the day that separates the actual part from the forecast. */
  today: string;
  /** Every day of the period, first to last. */
  days: readonly SpendingDay[];
  /** FR 5: «Швидше за план» paints the crossing marker in the warning tone; other states in ink-muted. */
  pace?: BudgetPace;
  /** FR 9, the full variant: the card title, with the legend beside it. */
  title?: ReactNode;
  /** The height when the container gives none (and of the loading skeleton). */
  height?: number;
  /** The width when nothing can be measured. */
  width?: number;
}

interface Style {
  tone: ChartTone;
  width: number;
  dash?: readonly [number, number];
  marker: MarkerShape;
}

/** FR 2: the three series; colour is never the only sign (AC5): solid, dashed and dotted lines, circle, square, diamond. */
const SPENT: Style = { tone: "brand-2", width: 2.4, marker: "circle" };
const PLAN: Style = { tone: "chart-reference", width: 2, dash: [4, 4], marker: "square" };
const FORECAST: Style = { tone: "brand", width: 2, dash: [1, 5], marker: "diamond" };
/** FR 3: the long dash of the budget line tells it from the short dash of the plan. */
const BUDGET_DASH = "12 4";
const PAD = { top: 22, right: 56, bottom: 28, left: 12 } as const;
const INSET = 8;
const MIN_HEIGHT = 160;
const HEADROOM = 1.1;
/** How near (px) the forecast end may come to the budget line before the budget label moves below it. */
const LABEL_CLEARANCE = 26;
/** Half the width of the «≈ 28 лист.» label: nearer the right edge it ends at the plot edge, clear of the Y labels. */
const CROSSING_LABEL_HALF = 36;
const TIP_WIDTH = 280;

/** CHT-00 FR 7, FR 9: the plot fills the width and the height its container gives; `fallback` where nothing is measured. */
function useBoxSize(
  ref: RefObject<HTMLElement | null>,
  fallback: { width: number; height: number },
): { width: number; height: number } {
  const [size, setSize] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      const width = Math.floor(r.width) > 0 ? Math.floor(r.width) : fallback.width;
      const height = Math.floor(r.height) > 0 ? Math.max(MIN_HEIGHT, Math.floor(r.height)) : fallback.height;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, fallback.width, fallback.height]);
  return size;
}

const dateFormat = (locale: Locale, date: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(formatLocaleOf(locale), { ...options, timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/\s*р\.$/, "");
/** «1 лист.» (uk), «1 Nov» (en). */
const shortDay = (locale: Locale, date: string) =>
  dateFormat(locale, date, { day: "numeric", month: "short" });
/** «19 листопада» (uk), «19 November» (en). */
const longDay = (locale: Locale, date: string) => dateFormat(locale, date, { day: "numeric", month: "long" });
/** «3 листопада 2026» (uk). */
const fullDay = (locale: Locale, date: string) =>
  dateFormat(locale, date, { day: "numeric", month: "long", year: "numeric" });

const isSet = (v: string | null | undefined): v is string => v !== null && v !== undefined;

/**
 * CHT-02@accounts «Витрати проти бюджету» (canvas S-121): the cumulative spending of a budget period by day as steps with an
 * area, the plan curve, the dotted forecast from today, the budget as a long-dashed line with a direct label, the
 * «Сьогодні» marker, the crossing marker on the day the forecast runs out of the budget, a legend of three, a tooltip on
 * hover or focus that the arrows move by a day, the Y scale from 0 with 10 % headroom, and the text summary with a table.
 * The component computes nothing with a business meaning: plan, forecast and pace come in from the domain modules.
 */
export function SpendingVsBudgetChart(props: SpendingVsBudgetChartProps) {
  const values = [props.budget, ...props.days.flatMap((d) => [d.plan, d.spent, d.forecast])];
  const payments = props.days.flatMap((d) => (d.payments ?? []).map((p) => p.amount));
  if (!allDecimal([...values, ...payments])) return <InvalidChart height={props.height ?? 240} />;
  return <SpendingVsBudgetView {...props} />;
}

function SpendingVsBudgetView({
  label,
  currency,
  budget,
  today,
  days,
  pace = "within",
  title,
  height: fallbackHeight = 240,
  width: fallbackWidth = 640,
  alternativeTable = true,
  ...stateProps
}: SpendingVsBudgetChartProps) {
  const { t, locale } = useI18n();
  const tipId = useId();
  const altId = useId();
  const areaId = `ws-chart-area-${useId().replace(/:/g, "")}`;
  const plotBox = useRef<HTMLDivElement>(null);
  const fallback = useMemo(
    () => ({ width: fallbackWidth, height: fallbackHeight }),
    [fallbackWidth, fallbackHeight],
  );
  const { width, height } = useBoxSize(plotBox, fallback);
  const [active, setActive] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const n = days.length;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const top = PAD.top;
  const bottom = height - PAD.bottom;

  const model = useMemo(() => {
    const todayIdx = (() => {
      const k = days.findIndex((d) => d.date >= today);
      if (k === -1) return n - 1;
      return days[k]?.date === today ? k : Math.max(0, k - 1);
    })();
    const spentIdx = days.map((d, k) => (isSet(d.spent) ? k : -1)).filter((k) => k >= 0);
    const anySpending = spentIdx.some((k) => signOf(days[k]?.spent ?? "0") !== 0);
    const forecastIdx = anySpending
      ? days.map((d, k) => (isSet(d.forecast) && k >= todayIdx ? k : -1)).filter((k) => k >= 0)
      : [];
    const lastSpent = spentIdx.length ? (days[spentIdx[spentIdx.length - 1]!]?.spent ?? null) : null;
    const endForecast = forecastIdx.length
      ? (days[forecastIdx[forecastIdx.length - 1]!]?.forecast ?? null)
      : null;
    // FR 5: the day the forecast reaches the budget, only when the forecast at the period end exceeds it and the
    // budget is not already spent by today (EC2: no marker on a future date when overspent).
    let crossing: number | null = null;
    if (
      endForecast !== null &&
      compareDecimal(endForecast, budget) > 0 &&
      (lastSpent === null || compareDecimal(lastSpent, budget) < 0)
    ) {
      const k = forecastIdx.find((i) => compareDecimal(days[i]?.forecast ?? "0", budget) >= 0);
      crossing = k ?? null;
    }
    // FR 10: from 0 to the largest of the end forecast, the actual spending and the budget, plus 10 %.
    const peaks = [toNumber(budget), ...spentIdx.map((k) => toNumber(days[k]?.spent ?? "0"))];
    if (endForecast !== null) peaks.push(toNumber(endForecast));
    const peak = Math.max(0, ...peaks);
    const yMax = peak > 0 ? peak * HEADROOM : 1;
    return { todayIdx, spentIdx, anySpending, forecastIdx, lastSpent, endForecast, crossing, yMax };
  }, [days, today, budget, n]);

  const { todayIdx, spentIdx, anySpending, forecastIdx, crossing, yMax } = model;
  const xOf = (k: number) => PAD.left + (n <= 1 ? plotW / 2 : INSET + (k / (n - 1)) * (plotW - 2 * INSET));
  const y = (value: string | number) =>
    bottom - ((typeof value === "number" ? value : toNumber(value)) / yMax) * (bottom - top);
  const ticks = niceScale([0, yMax], true, 5).ticks.filter((v) => v <= yMax + 1e-9);
  const tickLabel = (v: number): string => {
    const text = String(Math.round(v * 100) / 100);
    return formatCompactNumber({ value: text, locale, axis: true }) ?? formatNumber(locale, text);
  };

  /** FR 2, AC6, EC1: a cumulative curve as day steps, from 0 on its first day. */
  const stepPath = (
    indexes: readonly number[],
    pick: (d: SpendingDay) => string | null | undefined,
  ): string => {
    let d = "";
    indexes.forEach((k, i) => {
      const v = pick(days[k]!) ?? "0";
      d += i === 0 ? `M${xOf(k)} ${y(0)}V${y(v)}` : `H${xOf(k)}V${y(v)}`;
    });
    return d;
  };
  const forecastPath = forecastIdx
    .map((k, i) => `${i === 0 ? "M" : "L"}${xOf(k)} ${y(days[k]?.forecast ?? "0")}`)
    .join("");

  const showSpent = anySpending && spentIdx.length > 0;
  const showForecast = forecastIdx.length > 1;
  const few = !anySpending;

  const draw = (st: Style, d: string) => (
    <path
      data-line=""
      // DS-16@ds FR 11: design v2 draws the solid series at `chart-line`; dashes and dots keep their width.
      className="ws-chart-line"
      data-tone={st.tone}
      data-weight={st.dash ? undefined : "line"}
      d={d}
      fill="none"
      stroke={toneVar(st.tone)}
      strokeWidth={st.width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={st.dash ? st.dash.join(" ") : undefined}
    />
  );
  const marker = (st: Style, k: number, value: string, className?: string) => (
    <MarkerShapeSvg
      tone={st.tone}
      {...(className ? { className } : {})}
      shape={st.marker}
      x={xOf(k)}
      y={y(value)}
      size={10}
      color={toneVar(st.tone)}
      outline="var(--ws-surface-200)"
      outlineWidth={2}
    />
  );

  // EC3: a week labels every day; a longer period every few days and always the last day.
  const every = n <= 7 ? 1 : Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 64))));
  const xLabels = days
    .map((d, k) => ({ d, k }))
    .filter(({ k }) => k === n - 1 || (k % every === 0 && n - 1 - k >= every));

  const signedMoney = (v: string) => {
    const s = signOf(v);
    const abs = s < 0 ? subDecimal("0", v) : v;
    return `${s > 0 ? "+" : s < 0 ? "−" : ""}${money(locale, abs, currency)}`;
  };
  const paymentText = (d: SpendingDay) =>
    (d.payments ?? []).map((p) =>
      t("chart.budget.payment", { name: p.name, amount: money(locale, p.amount, currency) }),
    );

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") setDismissed(true);
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      setDismissed(false);
      const step = event.key === "ArrowRight" ? 1 : -1;
      setActive((a) => Math.max(0, Math.min(n - 1, (a ?? todayIdx) + step)));
    }
  };
  const open = active !== null && !dismissed && days[active] !== undefined;
  const activeDay = active !== null ? days[active] : undefined;

  const empty = n === 0;
  const lastDay = days[n - 1];
  const todayDay = days[todayIdx];
  const summary = empty
    ? ""
    : [
        `${label}. `,
        t("chart.budget.summary", {
          spent: wholeMoney(locale, model.lastSpent ?? "0", currency),
          budget: wholeMoney(locale, budget, currency),
          days: String(spentIdx.length ? spentIdx[spentIdx.length - 1]! + 1 : 0),
          total: String(n),
          plan: wholeMoney(locale, todayDay?.plan ?? "0", currency),
        }),
        model.endForecast !== null && forecastIdx.length
          ? t("chart.budget.summary.forecast", { forecast: wholeMoney(locale, model.endForecast, currency) })
          : "",
        crossing !== null
          ? t("chart.budget.summary.crossing", { date: longDay(locale, days[crossing]?.date ?? "") })
          : "",
        ".",
      ].join("");
  const dash = t("chart.dash");
  const rows = days.map((d, k) => [
    longDay(locale, d.date),
    isSet(d.spent) && showSpent ? money(locale, d.spent, currency) : dash,
    money(locale, d.plan, currency),
    isSet(d.forecast) && forecastIdx.includes(k) ? money(locale, d.forecast, currency) : dash,
    paymentText(d).join(", ") || dash,
  ]);

  const legend = (
    <ul className="ws-chart-legend" data-legend="">
      {(
        [
          ["spent", SPENT, t("chart.budget.spent"), !showSpent],
          ["plan", PLAN, t("chart.budget.plan"), false],
          ["forecast", FORECAST, t("chart.forecast.legend"), !showForecast],
        ] as const
      ).map(([id, st, name, none]) => (
        <li key={id} className="ws-chart-legend-item" data-legend-item={id}>
          <Swatch kind="line" tone={st.tone} dash={st.dash} marker={st.marker} />
          <span className="ws-muted">
            <span data-legend-name="">{name}</span>
            {none ? ` · ${t("chart.budget.noData")}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );

  const crossingTone: ChartTone = pace === "faster" ? "warning-line" : "ink-muted";
  const budgetY = y(budget);
  // The forecast ends at the right edge, where the budget label sits: when it ends just above the line the label
  // goes below it, so the dotted line and the end marker never run through the text; a crossing label, always below
  // the line, then moves one row lower so the two labels never overprint at the right edge.
  const forecastEndY = showForecast ? y(model.endForecast ?? "0") : null;
  const budgetText = t("chart.budget.line", { amount: wholeMoney(locale, budget, currency) });
  const labelBelow =
    forecastEndY !== null && forecastEndY <= budgetY && budgetY - forecastEndY < LABEL_CLEARANCE;

  return (
    <div className="ws-chart ws-budget-chart" data-chart="spending-vs-budget" onKeyDown={onKey}>
      <ChartShell height={fallbackHeight} empty={empty} {...stateProps}>
        <div className="ws-budget-chart-head" data-chart-head="">
          {title ? <div className="ws-budget-chart-title">{title}</div> : null}
          {legend}
        </div>
        <div className="ws-budget-chart-plot" ref={plotBox}>
          <svg
            width={width}
            height={height}
            role="group"
            aria-label={label}
            aria-describedby={[open ? tipId : null, altId].filter(Boolean).join(" ")}
            tabIndex={0}
            className="ws-chart-svg"
            data-chart-plot=""
            data-y-min="0"
            data-y-max={String(yMax)}
            data-top={String(top)}
            data-bottom={String(bottom)}
            onFocus={(e) => {
              if (e.target === e.currentTarget) {
                setDismissed(false);
                setActive((a) => a ?? todayIdx);
              }
            }}
            onBlur={(e) => {
              if (e.target === e.currentTarget) setActive(null);
            }}
          >
            <g data-axis="y">
              {ticks.map((tick) => (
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
            </g>
            <g data-axis="x">
              {xLabels.map(({ d, k }) => (
                <text
                  key={d.date}
                  x={xOf(k)}
                  y={height - 8}
                  textAnchor={n > 7 && k === 0 ? "start" : n > 7 && k === n - 1 ? "end" : "middle"}
                  className="ws-chart-axis"
                >
                  {shortDay(locale, d.date)}
                </text>
              ))}
            </g>
            {showSpent ? (
              <g data-series="spent">
                {spentIdx.length > 1 ? (
                  // CHT-02@ds FR 2: design v2 fills with `chart-area` (18 % → 2 %); design v1 keeps the flat fill.
                  <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0"
                      style={{ stopColor: "var(--ws-chart-cat-1)", stopOpacity: "var(--ws-chart-area-top)" }}
                    />
                    <stop
                      offset="1"
                      style={{
                        stopColor: "var(--ws-chart-cat-1)",
                        stopOpacity: "var(--ws-chart-area-bottom)",
                      }}
                    />
                  </linearGradient>
                ) : null}
                {spentIdx.length > 1 ? (
                  <path
                    data-area=""
                    className="ws-chart-area"
                    style={{ ["--ws-chart-area-fill" as string]: `url(#${areaId})` }}
                    d={`${stepPath(spentIdx, (d) => d.spent)}V${y(0)}Z`}
                    fill={toneVar("brand-2")}
                    fillOpacity="var(--ws-chart-area-opacity)"
                    stroke="none"
                  />
                ) : null}
                {spentIdx.length > 1
                  ? draw(
                      SPENT,
                      stepPath(spentIdx, (d) => d.spent),
                    )
                  : null}
                {marker(
                  SPENT,
                  spentIdx[spentIdx.length - 1]!,
                  days[spentIdx[spentIdx.length - 1]!]?.spent ?? "0",
                  "ws-chart-marker-last",
                )}
              </g>
            ) : null}
            <g data-series="plan">
              {n > 1
                ? draw(
                    PLAN,
                    stepPath(
                      days.map((_d, k) => k),
                      (d) => d.plan,
                    ),
                  )
                : null}
              {lastDay ? marker(PLAN, n - 1, lastDay.plan) : null}
            </g>
            {showForecast ? (
              <g data-series="forecast">
                {draw(FORECAST, forecastPath)}
                {marker(FORECAST, forecastIdx[forecastIdx.length - 1]!, model.endForecast ?? "0")}
              </g>
            ) : null}
            {todayDay && !few ? (
              <g
                role="img"
                aria-label={t("chart.today.aria", { date: fullDay(locale, todayDay.date) })}
                className="ws-chart-today"
                data-today=""
              >
                <line
                  x1={xOf(todayIdx)}
                  x2={xOf(todayIdx)}
                  y1={top}
                  y2={bottom}
                  stroke="var(--ws-ink-muted)"
                  strokeWidth={1}
                />
                <text
                  x={xOf(todayIdx)}
                  y={top - 8}
                  textAnchor={todayIdx === 0 ? "start" : todayIdx === n - 1 ? "end" : "middle"}
                  className="ws-chart-event-label"
                >
                  {t("chart.today")}
                </text>
              </g>
            ) : null}
            {/* Over the other lines: none of them runs through the label of the budget. */}
            <g data-budget="">
              <line
                x1={PAD.left}
                x2={PAD.left + plotW}
                y1={budgetY}
                y2={budgetY}
                stroke={toneVar("chart-reference")}
                strokeWidth={1.5}
                strokeDasharray={BUDGET_DASH}
              />
              <LabelPlate
                x={PAD.left + plotW}
                y={labelBelow ? budgetY + 17 : budgetY - 9}
                anchor="end"
                text={budgetText}
              />
              <text
                x={PAD.left + plotW}
                y={labelBelow ? budgetY + 17 : budgetY - 9}
                textAnchor="end"
                className="ws-chart-target"
              >
                {budgetText}
              </text>
            </g>
            {crossing !== null && days[crossing] ? (
              <g
                role="img"
                aria-label={t("chart.budget.crossing.aria", { date: longDay(locale, days[crossing]!.date) })}
                data-crossing={days[crossing]!.date}
                data-tone={crossingTone}
              >
                <circle
                  cx={xOf(crossing)}
                  cy={budgetY}
                  r={6}
                  fill={toneVar(crossingTone)}
                  stroke="var(--ws-surface-200)"
                  strokeWidth={1.5}
                />
                <text x={xOf(crossing)} y={budgetY + 4} textAnchor="middle" className="ws-budget-chart-bang">
                  !
                </text>
                <LabelPlate
                  x={Math.min(xOf(crossing), PAD.left + plotW)}
                  y={budgetY + (labelBelow ? 40 : 22)}
                  anchor={xOf(crossing) > PAD.left + plotW - CROSSING_LABEL_HALF ? "end" : "middle"}
                  text={t("chart.budget.crossing", { date: shortDay(locale, days[crossing]!.date) })}
                />
                <text
                  x={Math.min(xOf(crossing), PAD.left + plotW)}
                  y={budgetY + (labelBelow ? 40 : 22)}
                  textAnchor={xOf(crossing) > PAD.left + plotW - CROSSING_LABEL_HALF ? "end" : "middle"}
                  className="ws-budget-chart-crossing"
                  fill={toneVar(crossingTone === "warning-line" ? "on-warning" : "ink-muted")}
                  data-crossing-label=""
                >
                  {t("chart.budget.crossing", { date: shortDay(locale, days[crossing]!.date) })}
                </text>
              </g>
            ) : null}
            {days.map((d, k) => {
              const half = Math.max(0, n <= 1 ? plotW / 2 : (plotW - 2 * INSET) / (n - 1) / 2);
              return (
                <rect
                  key={d.date}
                  data-day={d.date}
                  data-x={String(xOf(k))}
                  x={xOf(k) - half}
                  y={top}
                  width={half * 2}
                  height={Math.max(0, bottom - top)}
                  fill="transparent"
                  onPointerEnter={() => {
                    setDismissed(false);
                    setActive(k);
                  }}
                  onPointerLeave={() => setActive(null)}
                />
              );
            })}
            {open && active !== null ? (
              <line
                aria-hidden="true"
                x1={xOf(active)}
                x2={xOf(active)}
                y1={top}
                y2={bottom}
                className="ws-chart-cursor"
              />
            ) : null}
            {/* DS-16@ds FR 11, Q-108: design v2 shows the point of the day under the pointer or the focus. */}
            {open && active !== null && activeDay
              ? (
                  [
                    [SPENT, showSpent && active <= todayIdx ? activeDay.spent : null],
                    [PLAN, activeDay.plan],
                    // The forecast starts at the point of today: the marker of today is already there.
                    [
                      FORECAST,
                      showForecast && active > todayIdx && forecastIdx.includes(active)
                        ? activeDay.forecast
                        : null,
                    ],
                  ] as const
                ).map(([st, v]) =>
                  isSet(v) ? (
                    <circle
                      key={st.tone}
                      aria-hidden="true"
                      className="ws-chart-marker-point ws-chart-marker-v2"
                      data-tone={st.tone}
                      cx={xOf(active)}
                      cy={y(v)}
                      r={5}
                      fill={toneVar(st.tone)}
                      pointerEvents="none"
                    />
                  ) : null,
                )
              : null}
          </svg>
          {open && activeDay && active !== null
            ? (() => {
                const past = active <= todayIdx && showSpent && isSet(activeDay.spent);
                const ahead = !past && forecastIdx.includes(active) && showForecast;
                const lines: { key: string; name: string; value: string; st?: Style }[] = [];
                if (past) {
                  lines.push({
                    key: "spent",
                    name: t("chart.budget.spent"),
                    value: money(locale, activeDay.spent!, currency),
                    st: SPENT,
                  });
                } else if (ahead) {
                  lines.push({
                    key: "forecast",
                    name: t("chart.forecast.legend"),
                    value: money(locale, activeDay.forecast!, currency),
                    st: FORECAST,
                  });
                }
                lines.push({
                  key: "plan",
                  name: t("chart.budget.plan"),
                  value: money(locale, activeDay.plan, currency),
                  st: PLAN,
                });
                if (past)
                  lines.push({
                    key: "diff",
                    name: t("chart.budget.diff"),
                    value: signedMoney(subDecimal(activeDay.spent!, activeDay.plan)),
                  });
                const pays = paymentText(activeDay);
                const x = xOf(active);
                const place = placeTip(
                  x,
                  width,
                  TIP_WIDTH,
                  top,
                  height,
                  72 + 22 * (lines.length + pays.length),
                );
                return (
                  <div
                    role="tooltip"
                    id={tipId}
                    className="ws-chart-tip"
                    style={tipStyle(place, x, width, TIP_WIDTH)}
                  >
                    <div className="ws-chart-tip-title">{fullDay(locale, activeDay.date)}</div>
                    {lines.map((row) => (
                      <div className="ws-chart-tip-row" key={row.key}>
                        {row.st ? (
                          <Swatch kind="line" tone={row.st.tone} dash={row.st.dash} marker={row.st.marker} />
                        ) : (
                          <span className="ws-budget-chart-tip-gap" aria-hidden="true" />
                        )}
                        <span className="ws-chart-tip-name">{row.name}</span>
                        <b className="ws-tabular">{row.value}</b>
                      </div>
                    ))}
                    {pays.length ? (
                      <div className="ws-budget-chart-tip-payments">
                        <div className="ws-muted">{t("chart.budget.payments")}</div>
                        {pays.map((p, i) => (
                          <div key={i}>{p}</div>
                        ))}
                      </div>
                    ) : null}
                    {crossing === active ? (
                      <div className="ws-budget-chart-tip-exhausted">{t("chart.budget.exhausted")}</div>
                    ) : null}
                  </div>
                );
              })()
            : null}
        </div>
        {few ? (
          <p className="ws-budget-chart-note ws-muted" role="status">
            {t("chart.budget.noForecast")}
          </p>
        ) : null}
        <ChartAlternative
          table={alternativeTable}
          id={altId}
          summary={summary}
          caption={t("chart.alt.caption", { label })}
          head={[
            t("chart.budget.alt.day"),
            t("chart.budget.spent"),
            t("chart.budget.plan"),
            t("chart.forecast.legend"),
            t("chart.budget.payments"),
          ]}
          rows={rows}
        />
      </ChartShell>
    </div>
  );
}
