import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { formatCompactAmount, formatCompactNumber } from "../amount/compact.ts";
import {
  currencySymbolOf,
  formatMoney,
  formatNumber,
  formatPercent,
  useI18n,
  type Locale,
} from "@willowsum/i18n";
import type { ColorTokenName } from "../tokens/color.ts";
import { EmptyState } from "../states/EmptyState.tsx";
import { ErrorState } from "../states/ErrorState.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { useTooltip } from "../tooltip/Tooltip.tsx";
import { compareDecimal, isDecimal, signOf, subDecimal } from "./math.ts";

/** A colour token of the design system; the chart components set no colours of their own (CHT-00 FR 2). */
export type ChartTone = ColorTokenName;
export type MarkerShape = "circle" | "square" | "diamond";
/** DS-16@PoC FR 15: a colour computed from tokens (the goal progress line), kept as a ready CSS value. */
/** `#RRGGBB` is the colour of a category's card (BUD-01@PoC FR 10): data from the API, not a token of the chart. */
export type ChartColour = ChartTone | `var(${string}` | `color-mix(${string}` | `#${string}`;
export const toneVar = (tone: ChartColour): string =>
  /^(var\(|color-mix\(|#)/.test(tone) ? tone : `var(--ws-${tone})`;

export interface ChartErrorProps {
  /** What failed, instead of the default «Не вдалося побудувати графік». */
  text?: string;
  /** The request id for support («Код: …»). */
  code?: string;
  onRetry: () => void;
}

/** The states every chart of the module has (CHT-00 FR 6, DAT-05): loading, empty and error. */
export interface ChartStateProps {
  /** The skeleton of the chart's own height while the data loads. */
  loading?: boolean;
  /** The error state with «Спробувати ще раз» instead of the chart. */
  error?: ChartErrorProps;
  /** The empty state's title and text, instead of «Ще немає історії». */
  emptyTitle?: string;
  emptyText?: string;
  /**
   * CHT-00 FR 6: `false` when the screen shows its own table of the same rows next to the chart — the chart then keeps
   * only its text summary, so a screen reader does not read the data twice. Default `true`.
   */
  alternativeTable?: boolean;
}

/** CHT-00 FR 7: the chart fills the width its container gives; measured, with `fallback` where nothing can be measured. */
export function useChartWidth(ref: RefObject<HTMLElement | null>, fallback = 640): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Loading, error or empty instead of `children`; `children` only when the chart can be drawn. */
export function ChartShell({
  height,
  loading,
  error,
  empty,
  emptyTitle,
  emptyText,
  children,
}: ChartStateProps & { height: number; empty: boolean; children: ReactNode }) {
  const { t } = useI18n();
  if (loading) return <Skeleton variant="block" height={height} />;
  if (error)
    return (
      <div className="ws-chart-state" style={{ minHeight: height }}>
        <ErrorState
          placement="block"
          text={error.text ?? t("chart.error.text")}
          code={error.code}
          onRetry={error.onRetry}
        />
      </div>
    );
  if (empty)
    return (
      <div className="ws-chart-state" style={{ minHeight: height }}>
        <EmptyState
          placement="block"
          title={emptyTitle ?? t("chart.empty.title")}
          text={emptyText ?? t("chart.empty.text")}
        />
      </div>
    );
  return <>{children}</>;
}

/**
 * The "currency" of a chart whose values are per cent (a rate, not an amount): every value, change and axis label
 * is then shown as «25,0 %» with one digit (BUD-08@PoC FR 3).
 */
export const PERCENT = "%";

/** The full value, «3 144,46 €», or «25,0 %» for a percent chart. */
export const money = (locale: Locale, value: string, currency: string): string =>
  currency === PERCENT ? formatPercent(locale, value, { digits: 1 }) : formatMoney(locale, value, currency);

/** CHT-01 FR 10: the amount without kopecks, «15 000 €» (a percent chart keeps its percent). */
export const wholeMoney = (locale: Locale, value: string, currency: string): string =>
  currency === PERCENT ? money(locale, value, currency) : formatMoney(locale, value, currency, { digits: 0 });

/** DS-15, DS-16 FR 2: the abbreviated form from 1 000 (with the full one in the tooltip), the full form below. */
export function shortMoney(
  locale: Locale,
  value: string,
  currency: string,
): { text: string; abbreviated: boolean } {
  if (currency === PERCENT) return { text: money(locale, value, currency), abbreviated: false };
  const symbol = currencySymbolOf(locale, currency);
  const compact = formatCompactAmount({ value, currency: symbol, locale });
  return compact === null
    ? { text: money(locale, value, currency), abbreviated: false }
    : { text: compact, abbreviated: true };
}

/**
 * DS-16@poc FR 1, FR 2: a tick of the value axis — with the currency on every tick of a money axis («120 тис. €»,
 * «500 €»), without it on a per cent axis. A tick position is geometry (a number), shown with no trailing zeros.
 */
export function valueTick(locale: Locale, tick: number, currency: string): string {
  const value = String(Math.round(tick * 100) / 100);
  if (currency === PERCENT)
    return formatCompactNumber({ value, locale, axis: true }) ?? formatNumber(locale, value);
  const symbol = currencySymbolOf(locale, currency);
  return (
    formatCompactAmount({ value, currency: symbol, locale, trimZeros: true }) ??
    formatMoney(locale, value, currency, { digits: value.includes(".") ? 2 : 0 })
  );
}

/** Where a tick label starts, past the end of the plot. */
export const AXIS_LABEL_OFFSET = 8;

/**
 * The room right of the plot: `least`, or more when a tick label would not fit in it (a long currency sign). The
 * estimate is widened: Cyrillic letters such as «м» are wider in the font than `labelWidth` counts them.
 */
export const axisRoom = (least: number, labels: readonly string[]): number =>
  Math.max(least, ...labels.map((text) => AXIS_LABEL_OFFSET + Math.ceil(labelWidth(text) * 1.12) + 2));

/** The width of a 12 px label, close to the font's own and never less: jsdom and the first paint measure nothing. */
export function labelWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += /[\s.,:;'’()]/.test(ch) ? 3.5 : /[0-9]/.test(ch) ? 7.4 : 6.6;
  return w;
}

/** A legend or tooltip key: the shape of the series, so the colour is never the only sign (NFR-08 FR 4). */
export function Swatch({
  kind,
  tone,
  hatched = false,
  dotted = false,
  target = false,
  dash,
  marker = "circle",
}: {
  kind: "bar" | "line";
  tone: ChartColour;
  hatched?: boolean;
  dotted?: boolean;
  /** The key of the columns drawn against a target: their darker fill. */
  target?: boolean;
  dash?: readonly [number, number] | undefined;
  /** `null`: the line alone (the DS-17 forecast swatch, which is no series of its own). */
  marker?: MarkerShape | null;
}) {
  const color = toneVar(tone);
  if (kind === "bar")
    return (
      <span
        className={`ws-chart-swatch${hatched ? " ws-chart-swatch--hatched" : ""}${dotted ? " ws-chart-swatch--dotted" : ""}${target ? " ws-chart-swatch--target" : ""}`}
        style={{ ["--ws-chart-tone" as string]: color }}
        aria-hidden="true"
      />
    );
  return (
    <svg width="22" height="12" aria-hidden="true" className="ws-chart-swatch-line">
      <line
        className="ws-chart-swatch-stroke"
        data-tone={tone}
        x1="0"
        y1="6"
        x2="22"
        y2="6"
        stroke={color}
        strokeWidth="2"
        strokeDasharray={dash ? dash.join(" ") : undefined}
      />
      {marker ? (
        <MarkerShapeSvg
          shape={marker}
          x={11}
          y={6}
          size={6}
          color={color}
          outline="var(--ws-surface-200)"
          tone={tone}
          className="ws-chart-swatch-marker"
        />
      ) : null}
    </svg>
  );
}

/** The marker of a series (circle, square with a 2 px radius, diamond), with an outline in the surface colour. */
export function MarkerShapeSvg({
  shape,
  x,
  y,
  size,
  color,
  outline,
  outlineWidth = 1.5,
  className,
  tone,
}: {
  shape: MarkerShape;
  x: number;
  y: number;
  size: number;
  color: string;
  outline: string;
  outlineWidth?: number;
  /** DS-16@ds: a class the v2 rules draw with (`ws-chart-marker-last`, `ws-chart-marker-point`). */
  className?: string;
  /** The tone name, so the v2 rules can paint the first series in `chart-cat-1`. */
  tone?: ChartColour;
}) {
  const h = size / 2;
  const common = {
    fill: color,
    stroke: outline,
    strokeWidth: outlineWidth,
    "data-marker": shape,
    className,
    "data-tone": tone,
  } as const;
  if (shape === "circle") return <circle cx={x} cy={y} r={h} {...common} />;
  if (shape === "square") return <rect x={x - h} y={y - h} width={size} height={size} rx={2} {...common} />;
  return <path d={`M${x} ${y - h - 1}L${x + h + 1} ${y}L${x} ${y + h + 1}L${x - h - 1} ${y}Z`} {...common} />;
}

export interface TipRow {
  key: string;
  kind: "bar" | "line";
  name: string;
  tone: ChartColour;
  hatched?: boolean;
  dotted?: boolean;
  dash?: readonly [number, number] | undefined;
  marker?: MarkerShape | undefined;
  value: string | null;
  /** The value of the previous step, for the change. */
  previous: string | null;
  /** Which direction of the change is good: «down» for spending, «up» for income; none — neutral. */
  goodWhen?: "up" | "down" | undefined;
}

/** DS-14/DS-16 item 14: the change as an arrow and an amount without a sign; better or worse as a word and a colour. */
export function ChangeCell({
  row,
  currency,
  signed = false,
  suffix,
  whole = false,
}: {
  row: TipRow;
  currency: string;
  /** CHT-01 FR 7: no arrow, the amount carries its sign («−500,00 €»); without it the arrow stands and the sign is left out. */
  signed?: boolean;
  /** Shown after the amount in the colour of the change (the percent and the period of the summary row). */
  suffix?: ReactNode;
  /** CHT-01 FR 10: the amount without kopecks («▲ 3 000 €»). */
  whole?: boolean;
}) {
  const { t, locale } = useI18n();
  if (row.value === null || row.previous === null) return <span className="ws-muted">{t("chart.dash")}</span>;
  const diff = subDecimal(row.value, row.previous);
  const sign = signOf(diff);
  if (sign === 0)
    return (
      <span className="ws-muted" title={t("chart.delta.same")}>
        <span aria-hidden="true">{t("chart.dash")}</span>
        <span className="ws-visually-hidden">{t("chart.delta.same")}</span>
      </span>
    );
  const abs = sign < 0 ? subDecimal("0", diff) : diff;
  const amount = whole ? wholeMoney(locale, abs, currency) : money(locale, abs, currency);
  const up = sign > 0;
  const good = row.goodWhen === undefined ? undefined : (row.goodWhen === "up") === up;
  const tone = good === undefined ? "ws-muted" : good ? "ws-gain" : "ws-loss";
  const word = good === undefined ? "" : ` · ${t(good ? "chart.delta.better" : "chart.delta.worse")}`;
  return (
    <span
      className={tone}
      data-direction={up ? "up" : "down"}
      title={good === undefined ? undefined : t(good ? "chart.delta.better" : "chart.delta.worse")}
    >
      <span aria-hidden="true">{signed ? `${up ? "+" : "−"}${amount}` : `${up ? "▲" : "▼"} ${amount}`}</span>
      <span className="ws-visually-hidden">{`${t(up ? "chart.delta.up" : "chart.delta.down", { value: amount })}${word}`}</span>
      {suffix}
    </span>
  );
}

/** The tooltip table of a step: a title, and a row per series with the value and the change from the previous step. */
export function TipTable({
  id,
  title,
  rows,
  currency,
  withChange,
  style,
  percentOf,
  columns,
  signed = false,
}: {
  id: string;
  title: string;
  rows: TipRow[];
  currency: string;
  withChange: boolean;
  style?: CSSProperties;
  percentOf?: ((row: TipRow) => string | null) | undefined;
  /** The heads of the columns: «на <дата>», «Δ м/м», «%» (CMP-42). */
  columns?: { value: string; change: string; percent: string } | undefined;
  /** CHT-01 FR 7: signed amounts without an arrow; `percentOf` then gives the signed text. */
  signed?: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <div role="tooltip" id={id} className="ws-chart-tip" style={style}>
      <div className="ws-chart-tip-title">{title}</div>
      {columns ? (
        <div className="ws-chart-tip-row ws-chart-tip-head ws-muted">
          <span className="ws-chart-tip-name" />
          <span>{columns.value}</span>
          {withChange ? (
            <span className="ws-chart-tip-change">
              {columns.change}
              {percentOf ? ` · ${columns.percent}` : ""}
            </span>
          ) : null}
        </div>
      ) : null}
      {rows.map((row) => (
        <div className="ws-chart-tip-row" key={row.key}>
          <Swatch
            kind={row.kind}
            tone={row.tone}
            hatched={row.hatched ?? false}
            dotted={row.dotted ?? false}
            dash={row.dash}
            marker={row.marker ?? "circle"}
          />
          <span className="ws-chart-tip-name">{row.name}</span>
          <b className="ws-tabular">
            {row.value === null ? t("chart.dash") : money(locale, row.value, currency)}
          </b>
          {withChange ? (
            <span className="ws-chart-tip-change ws-tabular">
              <ChangeCell row={row} currency={currency} signed={signed} />
              {percentOf && percentOf(row) !== null ? (
                <span className="ws-muted">
                  {" "}
                  {percentOf(row)} {t("chart.tooltip.percent")}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export const maxDecimal = (values: readonly string[]): string =>
  values.reduce((best, v) => (compareDecimal(v, best) > 0 ? v : best), values[0] ?? "0");

/** The position of a tooltip inside the chart box: right of the anchor, left when it would run out of the box. */
export function placeTip(
  anchorX: number,
  boxWidth: number,
  tipWidth: number,
  anchorY: number,
  boxHeight: number,
  tipHeight: number,
): { left: number; top: number } {
  const gap = 12;
  const left = anchorX + gap + tipWidth <= boxWidth ? anchorX + gap : Math.max(0, anchorX - gap - tipWidth);
  const top = Math.max(0, Math.min(anchorY, boxHeight - tipHeight));
  return { left, top };
}

/**
 * DS-16 FR 7: the style of a compact tooltip (as wide as its content). Right of the anchor it is placed by its left
 * edge; when `placeTip` flipped it to the left, by its right edge, so a tooltip narrower than the estimate still
 * stands next to the anchor and not far from it.
 */
export function tipStyle(
  place: { left: number; top: number },
  anchorX: number,
  boxWidth: number,
  tipWidth: number,
): CSSProperties {
  const gap = 12;
  const flipped = place.left < anchorX && anchorX - gap - tipWidth >= 0;
  return flipped ? { right: boxWidth - anchorX + gap, top: place.top } : { left: place.left, top: place.top };
}

/**
 * DS-16 FR 7, AC2: the compact tooltip of one abbreviated value on the chart — the column or date and the full
 * amount. Opened on hover and on keyboard focus of the value; the chart closes it on Esc.
 */
export function ValueTip({
  id,
  title,
  value,
  style,
}: {
  id: string;
  title: string;
  value: string;
  style?: CSSProperties;
}) {
  return (
    <div role="tooltip" id={id} className="ws-chart-tip" style={style}>
      <div className="ws-chart-tip-title">{title}</div>
      <b className="ws-tabular">{value}</b>
    </div>
  );
}

/**
 * DS-16 FR 5, EC1: a row of the legend of 4 and more lines — a radio button that highlights its line. A long name
 * stays on one line with an ellipsis; only then does the button itself get a tooltip with the full name (no focusable
 * element inside the button).
 */
export function LegendButton({
  name,
  checked,
  onChoose,
  children,
  value,
}: {
  name: string;
  checked: boolean;
  onChoose: () => void;
  /** The swatch of the line. */
  children: ReactNode;
  value: ReactNode;
}) {
  const text = useRef<HTMLSpanElement | null>(null);
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    const node = text.current;
    if (!node) return;
    const measure = () => setTruncated(node.scrollWidth > node.clientWidth + 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [name]);
  const { triggerProps, tooltip } = useTooltip(name, truncated);
  return (
    <>
      <button
        {...triggerProps}
        type="button"
        role="radio"
        aria-checked={checked}
        className="ws-chart-legend-button"
        onClick={onChoose}
      >
        {children}
        <span ref={text} className="ws-truncate">
          {name}
        </span>
        {value}
      </button>
      {tooltip}
    </>
  );
}

/** CHT-00 FR 1: a value that is not a plain decimal string cannot be drawn; the chart shows its error state instead of throwing. */
export const allDecimal = (values: readonly (string | null | undefined)[]): boolean =>
  values.every((v) => v === null || v === undefined || isDecimal(v));

export function InvalidChart({ height }: { height: number }) {
  const { t } = useI18n();
  const [marker = "", ...rest] = t("state.error.title").split(" ");
  return (
    <div className="ws-chart ws-chart-state" role="alert" data-chart="invalid" style={{ minHeight: height }}>
      <p>
        <span aria-hidden="true">{marker} </span>
        {rest.join(" ")} · {t("chart.error.text")}
      </p>
    </div>
  );
}

/**
 * CHT-00 FR 6, AC3 / CHT-01 FR 11: the text summary and the table alternative of a chart. Both are read by a screen reader
 * (visually hidden) and show the same data with the same rounding as the chart; the summary is the description of the
 * plot. A chart without data has none (the empty state stands instead of an empty table).
 */
export function ChartAlternative({
  id,
  summary,
  caption,
  head,
  rows,
  table = true,
}: {
  id: string;
  summary: string;
  caption: string;
  head: readonly string[];
  rows: readonly (readonly string[])[];
  /** `false`: the summary only (the screen has its own table of the same rows). */
  table?: boolean;
}) {
  return (
    <div className="ws-visually-hidden" data-chart-alt="">
      <p id={id} data-chart-summary="">
        {summary}
      </p>
      {table ? (
        <table data-chart-table="">
          <caption>{caption}</caption>
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) =>
                  c === 0 ? (
                    <th key={c} scope="row">
                      {cell}
                    </th>
                  ) : (
                    <td key={c}>{cell}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
