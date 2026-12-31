import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@willowsum/i18n";
import { currencySymbolOf, formatNumber } from "@willowsum/i18n";
import { formatCompactNumber } from "../amount/compact.ts";
import { TruncatedText } from "../tooltip/Tooltip.tsx";
import { addDecimal, compareDecimal, subDecimal, niceScale, signOf, toNumber, type Scale } from "./math.ts";
import {
  ChartShell,
  InvalidChart,
  MarkerShapeSvg,
  allDecimal,
  Swatch,
  labelWidth,
  TipTable,
  money,
  PERCENT as CHART_PERCENT,
  placeTip,
  tipStyle,
  ValueTip,
  shortMoney,
  toneVar,
  useChartWidth,
  type ChartStateProps,
  type ChartColour,
  type ChartTone,
  type MarkerShape,
  type TipRow,
  ChartAlternative,
  wholeMoney,
} from "./shared.tsx";
import {
  TARGET_MAX_BAR,
  covers,
  markHalf,
  overOf,
  placeTargets,
  type ColumnTarget,
  type TargetPlacement,
} from "./target.tsx";

export interface BarCategory {
  id: string;
  /** The label under the column («жовт.»); one line, cut with «…» when it does not fit. */
  label: string;
  /** The full name for the legend, the tooltip and the screen reader («жовтень 2026»). */
  full?: string;
  /**
   * A period that has not ended: the word («триває») written under the label; its plain columns are hatched, so the
   * mark is not by colour alone. The caller says it in `full` too, for the tooltip and the screen reader.
   */
  unfinished?: string;
}

export interface BarSeries {
  id: string;
  name: string;
  /** A decimal amount per category; null — no value (nothing is drawn). */
  values: readonly (string | null)[];
  /** A colour token; by default the order of CMP-47: brand, brand-2, ink-muted, border-control. */
  tone?: ChartColour;
  /** Stripes (3 px at 45°) instead of a fill; the fifth series «Інші · N» and a part such as «з цілей». */
  hatched?: boolean;
  /** A dot pattern in the series' colour: a part of the same whole, such as the spending «з цілей» (BUD-08@PoC FR 10). */
  dotted?: boolean;
  goodWhen?: "up" | "down";
  /**
   * DS-01@PoC AC24: one colour token per column, for a chart whose columns are the categories of one measure: each
   * column takes the colour of its category's chip (`chart-cat-N`), «Інші · N» is `chart-other` and last. A column
   * without an entry keeps `tone`.
   */
  columnTones?: readonly (ChartTone | undefined)[];
}

/** A line drawn over the bars on the same scale (a plan, an income). */
export interface ChartLine {
  id: string;
  name: string;
  values: readonly (string | null)[];
  tone?: ChartTone;
  /** Dash and gap in px: plan 4 / 4, budget 12 / 4, solid when absent. */
  dash?: readonly [number, number];
  marker?: MarkerShape;
  /** A horizontal level over each column, as the plan is; otherwise a polyline through the column centres. */
  step?: boolean;
  goodWhen?: "up" | "down";
}

export interface BarChartProps extends ChartStateProps {
  /** The accessible name of the chart. */
  label: string;
  categories: readonly BarCategory[];
  series: readonly BarSeries[];
  lines?: readonly ChartLine[];
  /** A target over each column of a one-series chart: the mark, the part above it and the labels on the chart. */
  target?: ColumnTarget;
  /** `stacked`: segments of one column 2 px apart; `percent`: every column is 100 %. Default: `stacked` for several series, else a single bar. */
  mode?: "single" | "stacked" | "percent";
  /** ISO currency code of all values, or `%` when they are per cent (a rate): then they are shown as «25,0 %». */
  currency: string;
  /** The height of the plot in px; the width is the container's. */
  height?: number;
  /** The width to use where it cannot be measured (tests). */
  width?: number;
  /** Value labels above the columns: default for single and stacked charts of 6 columns or fewer. */
  showValues?: boolean;
  /** The legend of series and lines with the value of the last category. */
  legend?: boolean;
  /** Makes the columns buttons («натисніть на стовпчик»): called with the category index. */
  onBarClick?: (index: number) => void;
  /** The tooltip title suffix, e.g. «Δ м/м»: the change in the table is against the previous column. */
  changeLabel?: string;
}

/** A colour as a part of an element id: `url(#…)` takes no «#» or brackets inside. */
const idPart = (tone: ChartColour) => tone.replace(/[^\w-]/g, "");

const DEFAULT_TONES: readonly ChartTone[] = ["brand", "brand-2", "ink-muted", "border-control", "ink-muted"];
const MAX_SERIES = 5;
const AXIS_WIDTH = 56;
const PAD = { top: 22, right: AXIS_WIDTH, bottom: 24, left: 8 } as const;
/** The row under the axis labels for the word of a period that has not ended. */
const NOTE_ROW = 14;
const MAX_BAR = 44;
const GAP = 2;
const RADIUS = 4;
const MIN_BAR = 2;
/** The least room between two labels that stand side by side. */
const LABEL_GAP = 4;
/** Design v2 (board DS15): the cap of a plan or limit column reaches this far past the bar on each side. */
const CAP_OVERHANG = 4;
/** Design v2: the room between a cap and the value label above it. */
const CAP_LABEL_GAP = 7;
/** The width the placement assumes for the compact tooltip of a value label (DS-16 FR 7); the tooltip itself takes its content's width. */
const VALUE_TIP_WIDTH = 180;

/** CMP-47 AC1: more than 5 series — the 4 largest and «Інші · N» (the sum), hatched and last. */
function collapse(series: readonly BarSeries[], other: (n: number) => string): BarSeries[] {
  if (series.length <= MAX_SERIES) return [...series];
  const total = (s: BarSeries) => s.values.reduce<string>((sum, v) => addDecimal(sum, v ?? "0"), "0");
  const ranked = [...series].sort((a, b) => compareDecimal(total(b), total(a)));
  const keep = new Set(ranked.slice(0, MAX_SERIES - 1).map((s) => s.id));
  const rest = series.filter((s) => !keep.has(s.id));
  const count = rest[0]?.values.length ?? 0;
  const values = Array.from({ length: count }, (_, i) => {
    const parts = rest.map((s) => s.values[i] ?? null).filter((v): v is string => v !== null);
    return parts.length ? parts.reduce((sum, v) => addDecimal(sum, v), "0") : null;
  });
  return [
    ...series.filter((s) => keep.has(s.id)),
    { id: "other", name: other(rest.length), values, hatched: true },
  ];
}

/** Design v2 (board DS15): a dashed stepped line (a plan, a limit) is a separate cap over each column. */
const capped = (l: ChartLine): boolean => Boolean(l.step && l.dash);

/** DS-01@PoC AC24: a dashed reference line (the plan, the budget) is `chart-reference` unless the caller names a tone. */
const lineTone = (l: ChartLine): ChartTone => l.tone ?? (l.dash ? "chart-reference" : "ink-muted");

function barPath(x: number, y: number, w: number, h: number, round: "top" | "bottom" | "none"): string {
  const r = round === "none" ? 0 : Math.min(RADIUS, w / 2, h);
  if (round === "top")
    return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
  if (round === "bottom")
    return `M${x} ${y}V${y + h - r}Q${x} ${y + h} ${x + r} ${y + h}H${x + w - r}Q${x + w} ${y + h} ${x + w} ${y + h - r}V${y}Z`;
  return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
}

/**
 * Whether labels of these widths, each centred on its column, stay apart, stay between `left` and `right` and stay
 * clear of the neighbour's bar (`reach` is the half width a label may take towards it).
 */
function labelsFit(
  widths: readonly number[],
  centre: (i: number) => number,
  band: number,
  left: number,
  right: number,
  reach: number,
): boolean {
  return widths.every((w, i) => {
    if (w === 0) return true;
    const next = widths[i + 1] ?? 0;
    return (
      w / 2 <= reach &&
      centre(i) - w / 2 >= left &&
      centre(i) + w / 2 <= right &&
      (next === 0 || w / 2 + next / 2 + LABEL_GAP <= band)
    );
  });
}

interface Segment {
  series: BarSeries;
  tone: ChartColour;
  index: number;
  category: number;
  value: string;
  x: number;
  y: number;
  w: number;
  h: number;
  round: "top" | "bottom" | "none";
}

/**
 * CMP-47@PoC: the vertical bar chart (one series, stacked or 100 %) with optional lines over it on the same scale,
 * CHT-00 FR 4 and DS-16. The scale always starts at zero and is labelled on the right; negative columns go below the
 * zero line with the label under the column; the ends on the data side are rounded 4 px; stacked segments are 2 px
 * apart. Series differ by fill, hatching and legend, not by colour alone. Columns are reachable by Tab, named
 * «series, category, value»; the tooltip opens on hover and on focus, closes with Esc, and only repeats what is
 * on the chart or in the legend. No appearance animation (CHT-00 «Бізнес-правила»).
 */
export function BarChart(props: BarChartProps) {
  const values = [
    ...props.series.flatMap((s) => s.values),
    ...(props.lines ?? []).flatMap((l) => l.values),
    ...(props.target?.values ?? []),
  ];
  if (!allDecimal(values)) return <InvalidChart height={props.height ?? 300} />;
  return <BarChartView {...props} />;
}

function BarChartView({
  label,
  categories,
  series: given,
  lines = [],
  target,
  mode,
  currency,
  height = 300,
  width: fallbackWidth,
  showValues,
  legend = true,
  onBarClick,
  changeLabel,
  alternativeTable = true,
  ...stateProps
}: BarChartProps) {
  const { t, locale } = useI18n();
  const tipId = useId();
  const patternId = useId();
  const box = useRef<HTMLDivElement>(null);
  const measured = useChartWidth(box, fallbackWidth ?? 640);
  const width = measured;
  const [active, setActive] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  /** DS-16 AC2: the column whose abbreviated value label is hovered or focused. */
  const [valueTip, setValueTip] = useState<number | null>(null);
  const valueTipId = useId();

  const series = useMemo(() => collapse(given, (n) => t("chart.other", { count: String(n) })), [given, t]);
  const kind = mode ?? (series.length > 1 ? "stacked" : "single");
  const toneOf = (s: BarSeries, i: number): ChartColour => s.tone ?? DEFAULT_TONES[i] ?? "ink-muted";
  const n = categories.length;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const band = n ? plotW / n : 0;
  const barW = Math.min(target ? TARGET_MAX_BAR : MAX_BAR, band * 0.6);
  // Room for two lines of labels above the highest column.
  const top = target ? 2 * PAD.top : PAD.top;
  const noteRow = categories.some((c) => c.unfinished !== undefined) ? NOTE_ROW : 0;
  const bottom = height - PAD.bottom - noteRow;

  const model = useMemo(() => {
    // Per column: the positive and the negative stack in numbers (geometry only).
    const stacks = categories.map((_, c) => {
      let pos = 0;
      let neg = 0;
      for (const s of kind === "single" ? series.slice(0, 1) : series) {
        const v = s.values[c];
        if (v === null || v === undefined) continue;
        if (toNumber(v) >= 0) pos += toNumber(v);
        else neg += toNumber(v);
      }
      return { pos, neg };
    });
    let scale: Scale;
    if (kind === "percent") scale = { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] };
    else {
      const all = [
        ...stacks.flatMap((s) => [s.pos, s.neg]),
        ...[...lines, ...(target ? [target] : [])].flatMap((l) =>
          l.values.filter((v): v is string => v !== null).map(toNumber),
        ),
      ];
      scale = niceScale(all, true);
    }
    return { stacks, scale };
  }, [categories, series, lines, target, kind]);

  const { scale, stacks } = model;
  const y = (v: number) => bottom - ((v - scale.min) / (scale.max - scale.min)) * (bottom - top);
  const zeroY = y(0);
  const hasNegative = stacks.some((s) => s.neg < 0);

  const segments = useMemo(() => {
    const out: Segment[] = [];
    categories.forEach((_, c) => {
      const x = PAD.left + band * c + (band - barW) / 2;
      const totals = stacks[c] ?? { pos: 0, neg: 0 };
      const posTotal = kind === "percent" ? totals.pos + Math.abs(totals.neg) : 1;
      let up = 0;
      let down = 0;
      const used = (kind === "single" ? series.slice(0, 1) : series)
        .map((s, index) => ({ s, index, v: s.values[c] ?? null }))
        .filter((e): e is { s: BarSeries; index: number; v: string } => e.v !== null && signOf(e.v) !== 0);
      const lastPos = [...used].reverse().find((e) => signOf(e.v) > 0);
      const lastNeg = [...used].reverse().find((e) => signOf(e.v) < 0);
      for (const { s, index, v } of used) {
        const raw = kind === "percent" ? (toNumber(v) / (posTotal || 1)) * 100 : toNumber(v);
        const positive = raw >= 0;
        const from = positive ? up : down;
        const to = from + raw;
        if (positive) up = to;
        else down = to;
        const y1 = y(Math.max(from, to));
        const y2 = y(Math.min(from, to));
        let h = Math.max(MIN_BAR, y2 - y1);
        let yy = y1;
        // Segments of one stack are 2 px apart: the later one gives up 2 px at the joint.
        const joint = from !== 0 && kind !== "single";
        if (joint && h > GAP + MIN_BAR) {
          if (positive) h -= GAP;
          else {
            yy += GAP;
            h -= GAP;
          }
        }
        const outer = positive ? lastPos?.s.id === s.id : lastNeg?.s.id === s.id;
        out.push({
          series: s,
          tone: s.columnTones?.[c] ?? toneOf(s, index),
          index,
          category: c,
          value: v,
          x,
          y: yy,
          w: barW,
          h,
          round: outer ? (positive ? "top" : "bottom") : "none",
        });
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, series, kind, band, barW, scale.min, scale.max, height, top]);

  const altId = useId();
  // CHT-00 FR 6, AC3: the text summary and the table of all the given series (not the collapsed «Інші · N»).
  const colName = (c: number) => categories[c]?.full ?? categories[c]?.label ?? "";
  const altSummary = (): string => {
    const items = given.map((s) => {
      const filled = s.values.filter((v): v is string => v != null);
      const start = filled[0];
      const end = filled.at(-1);
      if (start === undefined || end === undefined)
        return t("chart.alt.item", { name: s.name, start: "—", end: "—", change: "—" });
      const diff = subDecimal(end, start);
      return t("chart.alt.item", {
        name: s.name,
        start: money(locale, start, currency),
        end: money(locale, end, currency),
        change: `${signOf(diff) > 0 ? "+" : ""}${money(locale, diff, currency)}`,
      });
    });
    return t("chart.alt.summary", {
      label,
      from: colName(0),
      to: colName(categories.length - 1),
      items: items.join(" "),
    });
  };

  const columnNames = (c: number) => categories[c]?.full ?? categories[c]?.label ?? "";
  // CHT-00 FR 5: a category name is cut only when it would touch a neighbour's or leave the chart.
  const centre = (i: number) => PAD.left + band * i + band / 2;
  const names = categories.map((c) => c.label);
  const nameFits = (i: number): boolean => {
    const w = labelWidth(names[i] ?? "");
    const near = [names[i - 1], names[i + 1]].filter((v): v is string => v !== undefined);
    return (
      centre(i) - w / 2 >= 0 &&
      centre(i) + w / 2 <= width &&
      near.every((other) => w / 2 + labelWidth(other) / 2 + LABEL_GAP <= band)
    );
  };
  const cut = (i: number): string => {
    const text = names[i] ?? "";
    if (nameFits(i) || labelWidth(text) + LABEL_GAP <= band) return text;
    let head = text;
    while (head.length > 1 && labelWidth(head) + labelWidth("…") + LABEL_GAP > band) head = head.slice(0, -1);
    return `${head}…`;
  };

  /** The total over a column, as its value label shows it (null when the column has no value). */
  const valueTipSum = (c: number): string | null =>
    (kind === "single" ? series.slice(0, 1) : series).reduce<string | null>(
      (acc, s) => (s.values[c] == null ? acc : addDecimal(acc ?? "0", s.values[c] ?? "0")),
      null,
    );

  // DS-16 FR 3: the value labels never cover each other or a bar and never leave the plot. When they would, all lose
  // the currency sign; when they still would, none is drawn (the tooltip and the table keep every amount).
  const valuesWanted = !target && (showValues ?? (kind !== "percent" && n <= 6));
  const symbol = currency === CHART_PERCENT ? "" : currencySymbolOf(locale, currency);
  const valueLabels = categories.map((_c, i) => {
    const sum = valueTipSum(i);
    if (sum === null || kind === "percent") return null;
    const short = shortMoney(locale, sum, currency);
    const bare = symbol ? short.text.replace(symbol, "").trim() : short.text;
    return { sum, full: short.text, bare, abbreviated: short.abbreviated };
  });
  const fitting = (form: "full" | "bare"): boolean =>
    labelsFit(
      valueLabels.map((v) => (v ? labelWidth(v[form]) : 0)),
      centre,
      band,
      0,
      PAD.left + plotW,
      band - barW / 2 - GAP,
    );
  const valueForm = !valuesWanted ? null : fitting("full") ? "full" : fitting("bare") ? "bare" : null;

  const overAt = (c: number): string | null =>
    target ? overOf(series[0]?.values[c] ?? null, target.values[c] ?? null) : null;

  const tipRows = (c: number): TipRow[] => [
    ...series.map((s, i) => ({
      key: s.id,
      kind: "bar" as const,
      name: s.name,
      tone: toneOf(s, i),
      hatched: s.hatched ?? false,
      dotted: s.dotted ?? false,
      value: s.values[c] ?? null,
      previous: c > 0 ? (s.values[c - 1] ?? null) : null,
      goodWhen: s.goodWhen,
    })),
    ...lines.map((l) => ({
      key: l.id,
      kind: "line" as const,
      name: l.name,
      tone: lineTone(l),
      dash: l.dash,
      marker: l.marker,
      value: l.values[c] ?? null,
      previous: c > 0 ? (l.values[c - 1] ?? null) : null,
      goodWhen: l.goodWhen,
    })),
    ...(target
      ? [
          {
            key: "target",
            kind: "line" as const,
            name: target.name,
            tone: "ink" as ChartTone,
            value: target.values[c] ?? null,
            previous: c > 0 ? (target.values[c - 1] ?? null) : null,
          },
          {
            key: "over",
            kind: "bar" as const,
            name: target.overName,
            tone: "loss" as ChartTone,
            value: overAt(c),
            previous: c > 0 ? overAt(c - 1) : null,
          },
        ]
      : []),
  ];
  const tableTip = series.length > 1 || lines.length > 0 || target !== undefined;
  const needsTip = (c: number): boolean =>
    tableTip ||
    valueForm !== "full" ||
    cut(c) !== (categories[c]?.label ?? "") ||
    series.some((s) => {
      const v = s.values[c];
      return v !== null && v !== undefined && shortMoney(locale, v, currency).abbreviated;
    });

  const open = active !== null && !dismissed && needsTip(active);

  const targetLabels = (() => {
    if (!target) return null;
    const wide = markHalf(barW, band);
    const bare = (v: string) => {
      const text = wholeMoney(locale, v, currency);
      return symbol ? text.replace(symbol, "").trim() : text;
    };
    const form = (
      amount: (v: string) => string,
      planLabel: (amount: string) => string = target.label,
      half = wide,
    ) => {
      const plan = categories.map((_c, i) => {
        const v = target.values[i];
        return v == null ? "" : planLabel(amount(v));
      });
      const over = categories.map((_c, i) => {
        const v = overAt(i);
        return v === null ? "" : target.overLabel(amount(v));
      });
      const widths = (texts: string[]) => texts.map((x) => (x ? labelWidth(x) : 0));
      const place = placeTargets(widths(plan), widths(over), {
        band,
        half,
        left: PAD.left,
        right: PAD.left + plotW,
      });
      return { half, plan, over, place };
    };
    const signed = (v: string) => wholeMoney(locale, v, currency);
    const fits = (f: ReturnType<typeof form>) => f.place.plan === "beside" && f.place.over;
    // Shorter ends of the marks before a shorter label: the last plan keeps its currency sign at the right edge.
    let full = form(signed);
    for (let half = wide - 2; !fits(full) && half >= barW / 2 + 2; half -= 2) {
      const tight = form(signed, target.label, half);
      if (fits(tight)) full = tight;
    }
    const short = fits(full) ? full : form(bare);
    // The currency sign stays where the long form still stands somewhere and the short one stands no better.
    let chosen = full.place.plan !== "none" && !fits(short) && full.place.over ? full : short;
    // A narrow column has no room for «план 1 700»: the number alone stands over its mark, the legend names the mark.
    if (chosen.place.plan === "none") chosen = form(bare, (amount) => amount);
    // The amounts inside the columns: all with the currency sign, all without it, or none.
    const inside = (amount: (v: string) => string): string[] | null => {
      const texts = categories.map((_c, i) => {
        const v = series[0]?.values[i];
        return v == null ? "" : amount(v);
      });
      return texts.every((x) => labelWidth(x) <= barW - 4) ? texts : null;
    };
    return {
      ...chosen,
      inside: inside(signed) ?? inside(bare),
    };
  })();
  const clickable = onBarClick !== undefined;
  const select = (c: number) => {
    if (c !== active) setDismissed(false);
    setActive(c);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (valueTip !== null) {
      event.stopPropagation();
      setValueTip(null);
    } else if (open) {
      event.stopPropagation();
      setDismissed(true);
    }
  };

  /** Design v2: the highest cap of a column, so its value label stands above it and the cap never crosses it. */
  const capY = (c: number): number | null => {
    const tops = lines
      .filter(capped)
      .map((l) => l.values[c])
      .filter((v): v is string => v != null)
      .map((v) => y(toNumber(v)));
    return tops.length ? Math.min(...tops) : null;
  };

  const tickLabel = (v: number): string => {
    if (kind === "percent" || currency === CHART_PERCENT) return `${formatNumber(locale, String(v))} %`;
    const text = String(Math.round(v * 100) / 100);
    return formatCompactNumber({ value: text, locale, axis: true }) ?? formatNumber(locale, text);
  };

  /** The legend names the last period with a value that is not zero (the last one when all are zero or empty). */
  const legendIndexOf = (values: readonly (string | null)[]): number => {
    for (let c = n - 1; c >= 0; c--) {
      const v = values[c];
      if (v != null && signOf(v) !== 0) return c;
    }
    for (let c = n - 1; c >= 0; c--) if (values[c] != null) return c;
    return n - 1;
  };

  const anchor = active !== null ? { x: PAD.left + band * active + band / 2, y: top } : null;
  const tip =
    open && active !== null && anchor
      ? (() => {
          const place = placeTip(
            anchor.x,
            width,
            330,
            anchor.y,
            height,
            40 + 22 * (series.length + lines.length),
          );
          const title = changeLabel ? `${columnNames(active)} · ${changeLabel}` : columnNames(active);
          return (
            <TipTable
              id={tipId}
              title={title}
              rows={tableTip ? tipRows(active) : tipRows(active).slice(0, 1)}
              currency={currency}
              withChange={tableTip && active > 0}
              style={tipStyle(place, anchor.x, width, 330)}
            />
          );
        })()
      : null;

  // A column of a period that has not ended is hatched, unless its series has a pattern of its own or a target.
  const isRunning = (s: (typeof segments)[number]) =>
    !target && !s.series.hatched && !s.series.dotted && categories[s.category]?.unfinished !== undefined;
  const unfinishedTones = [...new Set(segments.filter(isRunning).map((s) => s.tone))];

  const empty =
    n === 0 ||
    (series.every((s) => s.values.every((v) => v === null)) &&
      lines.every((l) => l.values.every((v) => v === null)));

  return (
    <div className="ws-chart" ref={box} data-chart="bar" onKeyDown={onKey}>
      <ChartShell height={height} empty={empty} {...stateProps}>
        {legend && target ? (
          // The names only: the amounts stand on the chart.
          <ul className="ws-chart-legend">
            {series.map((s, i) => (
              <li key={s.id} className="ws-chart-legend-item">
                <Swatch kind="bar" tone={toneOf(s, i)} target />
                <span className="ws-muted">{s.name}</span>
              </li>
            ))}
            <li className="ws-chart-legend-item">
              <Swatch kind="bar" tone="loss" />
              <span className="ws-muted">{target.overName}</span>
            </li>
            <li className="ws-chart-legend-item">
              <Swatch kind="line" tone="ink" marker={null} />
              <span className="ws-muted">{target.name}</span>
            </li>
          </ul>
        ) : legend ? (
          <ul className="ws-chart-legend">
            {series.map((s, i) => (
              <LegendItem
                key={s.id}
                swatch={
                  <Swatch
                    kind="bar"
                    tone={toneOf(s, i)}
                    hatched={s.hatched ?? false}
                    dotted={s.dotted ?? false}
                  />
                }
                name={s.name}
                category={
                  categories[legendIndexOf(s.values)]?.full ?? categories[legendIndexOf(s.values)]?.label
                }
                value={s.values[legendIndexOf(s.values)] ?? null}
                currency={currency}
              />
            ))}
            {lines.map((l) => (
              <LegendItem
                key={l.id}
                capped={capped(l)}
                swatch={<Swatch kind="line" tone={lineTone(l)} dash={l.dash} marker={l.marker ?? "circle"} />}
                name={l.name}
                category={
                  categories[legendIndexOf(l.values)]?.full ?? categories[legendIndexOf(l.values)]?.label
                }
                value={l.values[legendIndexOf(l.values)] ?? null}
                currency={currency}
              />
            ))}
          </ul>
        ) : null}
        <div className="ws-chart-plot" style={{ height }}>
          <svg
            width={width}
            height={height}
            role="group"
            aria-label={label}
            aria-describedby={empty ? undefined : altId}
            className="ws-chart-svg"
          >
            <defs>
              {series.map((s, i) =>
                s.hatched ? (
                  <pattern
                    key={s.id}
                    id={`${patternId}-${s.id}`}
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="6" height="6" fill="var(--ws-surface-200)" />
                    <rect width="3" height="6" fill={toneVar(toneOf(s, i))} />
                  </pattern>
                ) : s.dotted ? (
                  <pattern
                    key={s.id}
                    id={`${patternId}-${s.id}`}
                    width="4"
                    height="4"
                    patternUnits="userSpaceOnUse"
                  >
                    <rect width="4" height="4" fill="var(--ws-surface-200)" />
                    <circle cx="2" cy="2" r="1" fill={toneVar(toneOf(s, i))} />
                  </pattern>
                ) : null,
              )}
              {unfinishedTones.map((tone) => (
                <pattern
                  key={tone}
                  id={`${patternId}-unfinished-${idPart(tone)}`}
                  width="6"
                  height="6"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="6" height="6" fill="var(--ws-surface-200)" />
                  <rect width="4" height="6" fill={toneVar(tone)} />
                </pattern>
              ))}
            </defs>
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
            {hasNegative ? (
              <line x1={PAD.left} x2={PAD.left + plotW} y1={zeroY} y2={zeroY} className="ws-chart-zero" />
            ) : null}
            {categories.map((c, i) => (
              <g key={c.id}>
                <rect
                  x={PAD.left + band * i}
                  y={top}
                  width={band}
                  height={bottom - top}
                  fill="transparent"
                  className={clickable ? "ws-chart-hit ws-chart-hit--click" : "ws-chart-hit"}
                  onPointerEnter={() => select(i)}
                  onPointerLeave={() => setActive((a) => (a === i ? null : a))}
                  onClick={clickable ? () => onBarClick(i) : undefined}
                />
                <text
                  x={PAD.left + band * i + band / 2}
                  y={height - 6 - noteRow}
                  textAnchor="middle"
                  className="ws-chart-axis"
                >
                  {cut(i)}
                </text>
                {c.unfinished !== undefined ? (
                  <text
                    x={PAD.left + band * i + band / 2}
                    y={height - 6}
                    textAnchor="middle"
                    className="ws-chart-axis ws-chart-axis-note"
                  >
                    {c.unfinished}
                  </text>
                ) : null}
              </g>
            ))}
            {segments.map((s) => {
              const plan = target?.values[s.category] ?? null;
              const over = overAt(s.category);
              const name = [
                t("chart.series.aria", {
                  series: s.series.name,
                  category: columnNames(s.category),
                  value: money(locale, s.value, currency),
                }),
                ...(target && plan !== null ? [target.label(money(locale, plan, currency))] : []),
                ...(target && over !== null ? [target.overLabel(money(locale, over, currency))] : []),
              ].join(", ");
              const common = {
                tabIndex: 0,
                "aria-label": name,
                "aria-describedby": open && active === s.category ? tipId : undefined,
                className: "ws-chart-bar",
                onFocus: () => select(s.category),
                onBlur: () => setActive((a) => (a === s.category ? null : a)),
                // DS-16 FR 7: the segment lies over the column's hit area, so it opens the tooltip on hover itself.
                onPointerEnter: () => select(s.category),
                onPointerLeave: () => setActive((a) => (a === s.category ? null : a)),
              };
              const running = isRunning(s);
              const patterned = s.series.hatched || s.series.dotted || running;
              const fill = running
                ? `url(#${patternId}-unfinished-${idPart(s.tone)})`
                : patterned
                  ? `url(#${patternId}-${s.series.id})`
                  : toneVar(s.tone);
              // A column above its target: the planned part up to the mark, the rest over it in `loss`.
              const markY = over !== null && plan !== null ? y(Math.max(0, toNumber(plan))) : null;
              const toned = { ["--ws-chart-tone" as string]: toneVar(s.tone) };
              const path =
                markY === null ? (
                  <path
                    d={barPath(s.x, s.y, s.w, s.h, s.round)}
                    fill={target ? undefined : fill}
                    stroke={patterned ? toneVar(s.tone) : undefined}
                    strokeWidth={patterned ? 1 : undefined}
                    className={target ? "ws-chart-target-fill" : undefined}
                    style={target ? toned : undefined}
                  />
                ) : (
                  <>
                    <path
                      d={barPath(s.x, markY, s.w, Math.max(0, zeroY - markY), "none")}
                      className="ws-chart-target-fill"
                      style={toned}
                    />
                    <path
                      d={barPath(
                        s.x,
                        Math.min(s.y, markY - GAP - MIN_BAR),
                        s.w,
                        Math.max(MIN_BAR, markY - GAP - s.y),
                        "top",
                      )}
                      className="ws-chart-over"
                    />
                  </>
                );
              return clickable ? (
                <g
                  key={`${s.series.id}-${s.category}`}
                  role="button"
                  data-segment={`${s.series.id}-${s.category}`}
                  {...common}
                  onClick={() => onBarClick(s.category)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onBarClick(s.category);
                    }
                  }}
                >
                  {path}
                </g>
              ) : (
                <g
                  key={`${s.series.id}-${s.category}`}
                  role="img"
                  data-segment={`${s.series.id}-${s.category}`}
                  {...common}
                >
                  {path}
                </g>
              );
            })}
            {valueForm
              ? categories.map((c, i) => {
                  const totals = stacks[i] ?? { pos: 0, neg: 0 };
                  const short = valueLabels[i];
                  if (!short) return null;
                  const negative = signOf(short.sum) < 0;
                  const at = negative ? y(totals.neg) + 14 : y(totals.pos) - 5;
                  // DS-16 FR 2, AC2: only an abbreviated label is underlined with dots and has the full amount in a
                  // tooltip, on hover and on keyboard focus.
                  const tipProps = short.abbreviated
                    ? {
                        tabIndex: 0,
                        "aria-describedby": valueTip === i ? valueTipId : undefined,
                        onPointerEnter: () => setValueTip(i),
                        onPointerLeave: () => setValueTip((v) => (v === i ? null : v)),
                        onFocus: () => setValueTip(i),
                        onBlur: () => setValueTip((v) => (v === i ? null : v)),
                      }
                    : {};
                  const cap = negative ? null : capY(i);
                  const lift = cap === null ? 0 : Math.min(0, cap - CAP_LABEL_GAP - at);
                  return (
                    <text
                      key={c.id}
                      style={lift ? { ["--ws-chart-cap-lift" as string]: `${lift}px` } : undefined}
                      x={PAD.left + band * i + band / 2}
                      y={at}
                      textAnchor="middle"
                      className={`ws-chart-value ws-tabular${short.abbreviated ? " ws-chart-value--short" : ""}`}
                      {...tipProps}
                    >
                      {short[valueForm]}
                    </text>
                  );
                })
              : null}
            {target && targetLabels ? (
              <TargetOverlay
                target={target}
                labels={targetLabels}
                widthOf={labelWidth}
                values={series[0]?.values ?? []}
                centre={centre}
                y={y}
                zeroY={zeroY}
                over={overAt}
              />
            ) : null}
            {lines.map((l) => (
              <LineOverlay
                key={l.id}
                line={l}
                band={band}
                barW={barW}
                left={PAD.left}
                y={y}
                active={open ? active : null}
              />
            ))}
            {open && active !== null ? (
              <line
                x1={PAD.left + band * active + band / 2}
                x2={PAD.left + band * active + band / 2}
                y1={top}
                y2={bottom}
                className="ws-chart-cursor"
              />
            ) : null}
          </svg>
          {tip}
          {valueTip !== null && valueTipSum(valueTip) !== null
            ? (() => {
                const x = PAD.left + band * valueTip + band / 2;
                const place = placeTip(x, width, VALUE_TIP_WIDTH, top, height, 48);
                return (
                  <ValueTip
                    id={valueTipId}
                    title={columnNames(valueTip)}
                    value={money(locale, valueTipSum(valueTip) ?? "0", currency)}
                    style={tipStyle(place, x, width, VALUE_TIP_WIDTH)}
                  />
                );
              })()
            : null}
        </div>
        {empty ? null : (
          <ChartAlternative
            table={alternativeTable}
            id={altId}
            summary={altSummary()}
            caption={t("chart.alt.caption", { label })}
            head={[
              t("chart.alt.category"),
              ...given.map((s) => s.name),
              ...lines.map((l) => l.name),
              ...(target ? [target.name, target.overName] : []),
            ]}
            rows={categories.map((_c, c) => [
              colName(c),
              ...given.map((s) => {
                const v = s.values[c];
                return v == null ? t("chart.dash") : money(locale, v, currency);
              }),
              ...lines.map((l) => {
                const v = l.values[c];
                return v == null ? t("chart.dash") : money(locale, v, currency);
              }),
              ...(target
                ? [target.values[c] ?? null, overAt(c)].map((v) =>
                    v === null ? t("chart.dash") : money(locale, v, currency),
                  )
                : []),
            ])}
          />
        )}
      </ChartShell>
    </div>
  );
}

function TargetOverlay({
  target,
  labels,
  widthOf,
  values,
  centre,
  y,
  zeroY,
  over,
}: {
  target: ColumnTarget;
  labels: {
    half: number;
    plan: string[];
    over: string[];
    place: { plan: TargetPlacement; over: boolean };
    inside: string[] | null;
  };
  widthOf: (text: string) => number;
  values: readonly (string | null)[];
  centre: (i: number) => number;
  y: (v: number) => number;
  zeroY: number;
  over: (i: number) => string | null;
}) {
  const { plan, over: overShown } = labels.place;
  const at = values.map((value, i) => {
    const planned = target.values[i] ?? null;
    const x = centre(i);
    const markY = planned === null ? null : y(toNumber(planned));
    const barTop = value === null ? zeroY : Math.min(zeroY, y(toNumber(value)));
    const above = Math.min(barTop, markY ?? barTop) - 6;
    const planText = markY === null || plan === "none" ? "" : (labels.plan[i] ?? "");
    const planAt = plan === "beside" ? { x: x + labels.half + 6, y: (markY ?? 0) + 4 } : { x, y: above };
    const overY =
      plan === "above" && planText
        ? above - 15
        : Math.min(barTop - 6, (markY ?? barTop) - (plan === "beside" ? 12 : 6));
    return { x, markY, barTop, planText, planAt, overY };
  });
  const box = (x: number, baseline: number, text: string, start = false) => {
    const w = widthOf(text);
    const x0 = start ? x : x - w / 2;
    return { x0, x1: x0 + w, y: baseline };
  };
  const taken = at.flatMap((a) =>
    a.planText ? [box(a.planAt.x, a.planAt.y, a.planText, plan === "beside")] : [],
  );
  return (
    <g className="ws-chart-targets" aria-hidden="true">
      {at.map(({ x, markY, barTop, planText, planAt, overY }, i) => {
        // The planned part starts at the mark when the column is above it.
        const bodyTop = over(i) !== null && markY !== null ? markY : barTop;
        const inside = zeroY - bodyTop >= 22 ? labels.inside?.[i] : undefined;
        const overText = overShown ? (labels.over[i] ?? "") : "";
        const overFree = overText !== "" && !taken.some((other) => covers(box(x, overY, overText), other));
        return (
          <g key={i}>
            {markY === null ? null : (
              <line
                className="ws-chart-target-mark"
                x1={x - labels.half}
                x2={x + labels.half}
                y1={markY}
                y2={markY}
              />
            )}
            {inside ? (
              <text x={x} y={bodyTop + 16} textAnchor="middle" className="ws-chart-target-inside ws-tabular">
                {inside}
              </text>
            ) : null}
            {planText ? (
              <text
                x={planAt.x}
                y={planAt.y}
                textAnchor={plan === "beside" ? "start" : "middle"}
                className="ws-chart-target-label ws-tabular"
              >
                {planText}
              </text>
            ) : null}
            {overFree ? (
              <text x={x} y={overY} textAnchor="middle" className="ws-chart-target-over ws-tabular">
                {overText}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function LegendItem({
  swatch,
  name,
  category,
  value,
  currency,
  capped: isCapped = false,
}: {
  capped?: boolean;
  swatch: React.ReactNode;
  name: string;
  category: string | undefined;
  value: string | null;
  currency: string;
}) {
  const { locale } = useI18n();
  const text = category ? `${name} · ${category}` : name;
  return (
    <li className="ws-chart-legend-item" data-capped={isCapped ? "" : undefined}>
      {swatch}
      <TruncatedText text={text} className="ws-muted" />
      {value !== null ? <b className="ws-tabular">{money(locale, value, currency)}</b> : null}
    </li>
  );
}

/**
 * A line over the columns: a polyline through the column centres, or a level per column (a step). Design v2 (DS-16@ds
 * FR 11, Q-108): a solid line has the width `chart-line`; the point of a column shows only under the pointer or the
 * focus, the last point always; a dashed stepped line is a cap over each column instead (board DS15).
 */
function LineOverlay({
  line,
  band,
  barW,
  left,
  y,
  active,
}: {
  line: ChartLine;
  band: number;
  barW: number;
  left: number;
  y: (v: number) => number;
  /** The column whose tooltip is open. */
  active: number | null;
}) {
  const tone = toneVar(lineTone(line));
  const caps = capped(line);
  const last = line.values.map((v) => v !== null).lastIndexOf(true);
  const points = line.values.map((v, i) =>
    v === null ? null : { x: left + band * i + band / 2, y: y(toNumber(v)), i },
  );
  let d = "";
  if (line.step) {
    let pen = false;
    points.forEach((p, i) => {
      if (!p) {
        pen = false;
        return;
      }
      const x0 = left + band * i;
      d += pen ? `V${p.y}H${x0 + band}` : `M${x0} ${p.y}H${x0 + band}`;
      pen = true;
    });
  } else {
    let pen = false;
    for (const p of points) {
      if (!p) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${p.x} ${p.y}`;
      pen = true;
    }
  }
  const half = barW / 2 + CAP_OVERHANG;
  const capPath = points.map((p) => (p ? `M${p.x - half} ${p.y}H${p.x + half}` : "")).join("");
  const hover = !caps && active !== null ? points[active] : null;
  return (
    <g className="ws-chart-line" aria-hidden="true">
      <path
        className={caps ? "ws-chart-step-path" : "ws-chart-line"}
        data-weight={line.dash ? undefined : "line"}
        d={d}
        fill="none"
        stroke={tone}
        strokeWidth={2}
        strokeDasharray={line.dash ? line.dash.join(" ") : undefined}
      />
      {caps ? (
        <path
          className="ws-chart-caps"
          d={capPath}
          fill="none"
          stroke={tone}
          strokeWidth={2}
          strokeDasharray={line.dash!.join(" ")}
        />
      ) : null}
      {points.map((p) =>
        p ? (
          <MarkerShapeSvg
            key={p.i}
            shape={line.marker ?? "circle"}
            x={p.x}
            y={p.y}
            size={7}
            color={tone}
            outline="var(--ws-surface-200)"
            className={
              caps
                ? "ws-chart-marker-minor"
                : p.i === last
                  ? "ws-chart-marker-last"
                  : // A value between two gaps has no segment: its marker is all that draws it.
                    !points[p.i - 1] && !points[p.i + 1]
                    ? "ws-chart-marker-alone"
                    : "ws-chart-marker-minor"
            }
          />
        ) : null,
      )}
      {hover ? (
        <circle
          className="ws-chart-marker-point ws-chart-marker-v2"
          cx={hover.x}
          cy={hover.y}
          r={5}
          fill={tone}
        />
      ) : null}
    </g>
  );
}
