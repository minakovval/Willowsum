import { formatMoney, formatPercent, formatPercentOrBelow, useI18n } from "@willowsum/i18n";
import type { CSSProperties } from "react";
import { Decimal } from "@willowsum/domain-kernel";
import { almostPercent, overLevel, usageFill, usagePercent, usageState, type DecimalInput } from "./rules.ts";
import { StatusMark } from "./StatusMark.tsx";

export interface UsageStatusProps {
  /** Spent and the limit: exact decimals (a string or a `Decimal`, never a float) in one currency; the limit is above zero. */
  spent: DecimalInput;
  limit: DecimalInput;
  /** A category with the attribute «обов'язкова»: a spent limit is «ліміт вичерпано» (grey), not «вичерпано». */
  mandatory?: boolean;
  /** The sum of the limits of the optional categories of the period; the overspend level is its share. */
  optionalLimits?: DecimalInput;
  /**
   * The tooltip of an exceeded bar and its accessible name, «✕ перевищено · −90,00 € (+900 %)» (DS-01@PoC FR 25,
   * AC17); the caller formats the amount in its currency.
   */
  overTip?: string;
  /** The category name and the budget currency: together they make the bar a named `progressbar` that speaks the amounts (CMP-55 AC3). */
  name?: string;
  currency?: string;
  className?: string;
}

/**
 * DS-23@PoC family А «Шкала використання ліміту»: a 6 px pill bar on `surface-300` and under it the state's marker
 * and word (and «N %» for «майже вичерпано»), then the second smaller line «використано N % ліміту» (the share the bar
 * shows) or «N % понад ліміт» (the overspend), a whole percent of the limit, and «менше 1 %» for a share above 0 and
 * below 1 %; «майже вичерпано» has no second line. The fill is the gradient `usage-0` … `usage-95` at the percent; an optional
 * category that is spent exactly is `over-1`; an overspend is a full bar and a tail past it, a shade `over-1` …
 * `over-8` by the share of the overspend in the optional limits. The gradient and the shades paint the bar only,
 * never the marker, the word or the sum. A mandatory category at its limit is grey (`ink-muted`).
 */
export function UsageStatus({
  spent,
  limit,
  mandatory = false,
  optionalLimits = "0",
  overTip,
  name,
  currency,
  className,
}: UsageStatusProps) {
  const { t, locale } = useI18n();
  const state = usageState(spent, limit, mandatory);
  const percent = usagePercent(spent, limit);
  const level = state === "over" ? overLevel(new Decimal(spent).minus(limit), optionalLimits) : undefined;
  const fillWidth = `${Decimal.min(100, Decimal.max(0, percent)).toFixed(2)}%`;
  const fillColor =
    state === "over"
      ? `var(--ws-over-${level})`
      : state === "exhausted"
        ? "var(--ws-over-1)"
        : state === "limitReached"
          ? "var(--ws-ink-muted)"
          : usageFill(percent);
  const fill: CSSProperties = { inlineSize: fillWidth, backgroundColor: fillColor };
  const tail: CSSProperties | undefined = level
    ? { inlineSize: `calc(var(--ws-space-1) * ${level})`, backgroundColor: `var(--ws-over-${level})` }
    : undefined;
  const tip = state === "over" ? overTip : undefined;
  // The second line says what the bar shows. «майже вичерпано · N %» already names the share, so it has none.
  const share = (value: Decimal, rounding: Parameters<Decimal["toDecimalPlaces"]>[1]) =>
    formatPercentOrBelow(locale, value.toFixed(), value.toDecimalPlaces(0, rounding).toFixed(0));
  const sub =
    state === "over"
      ? t("status.usage.overLimit", { percent: share(percent.minus(100), Decimal.ROUND_HALF_UP) })
      : state === "almost"
        ? undefined
        : t("status.usage.ofLimit", {
            // Down, so «100 %» waits for the whole limit. Nothing spent (or refunds above it) is «0 %».
            percent: share(percent.gt(0) ? percent : new Decimal("0"), Decimal.ROUND_DOWN),
          });
  const money = (v: DecimalInput) => formatMoney(locale, new Decimal(v).toFixed(2), currency ?? "");
  const over = new Decimal(spent).minus(limit);
  const speak: Record<string, string | number | boolean> =
    name && currency
      ? {
          role: "progressbar",
          "aria-label": name,
          "aria-valuemin": "0",
          "aria-valuenow": Decimal.min(spent, limit).toString(),
          "aria-valuemax": new Decimal(limit).toString(),
          "aria-valuetext": t(over.gt(0) ? "status.usage.spokenOver" : "status.usage.spoken", {
            name,
            spent: money(spent),
            limit: money(limit),
            amount: money(over.abs()),
          }),
          tabIndex: 0,
        }
      : tip
        ? { role: "img", "aria-label": tip }
        : { "aria-hidden": true };
  return (
    <div
      className={["ws-usage", className].filter(Boolean).join(" ")}
      data-state={state}
      data-level={level}
      title={tip}
    >
      <div className="ws-usage-track" {...speak} data-empty={state === "notStarted" ? "true" : undefined}>
        {state === "notStarted" ? null : <span className="ws-usage-fill" style={fill} />}
        {tail ? <span className="ws-usage-tail" style={tail} /> : null}
      </div>
      <StatusMark
        id={`a.${state}`}
        params={
          state === "almost" ? { percent: formatPercent(locale, almostPercent(spent, limit)) } : undefined
        }
      />
      {sub ? <span className="ws-usage-sub">{sub}</span> : null}
    </div>
  );
}
