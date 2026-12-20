import { Decimal } from "@willowsum/domain-kernel";
import { formatDelta, useI18n, type DeltaDirection, type DeltaInput } from "@willowsum/i18n";
import { HIDDEN_AMOUNT, useHideAmounts } from "../privacy/HideAmounts.tsx";

const TONE = { good: "ws-gain", bad: "ws-loss", none: "ws-muted" } as const;

/** CMP-08@ds FR 3: the step of the colour — up to 10 % inclusive of the percent as the user sees it is soft. */
export const SOFT_CHANGE_LIMIT = 10;

/** CMP-08@ds FR 1: the «no change» marker is «—» in design v2; design v1 keeps «–» (DS-04), the version layers show one. */
const FLAT_V1 = "\u2013";
const FLAT_V2 = "\u2014";

export interface DeltaProps extends DeltaInput {
  /** Which way is good: «up» for value, income (the default), «down» for spending, debt and liabilities. */
  better?: Extract<DeltaDirection, "up" | "down">;
}

/** `soft` when the percent, rounded to the one digit the user sees, is at most 10; no percent — `strong`. */
export function changeTier(percent: string | undefined): "soft" | "strong" {
  if (percent === undefined) return "strong";
  const seen = new Decimal(percent).abs().toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  return seen.lte(SOFT_CHANGE_LIMIT) ? "soft" : "strong";
}

/**
 * DS-04 items 4, 14, 16: a change with an arrow and a colour — «▲ 2,4 %» in `gain`, «▼ 2 п. п. м/м» in
 * `loss`, «– 0,0 %» in `ink-muted`; no «+» or «−», the arrow shows the direction. Screen readers hear
 * the accessible name with «зросло», «знизилось» or «без змін» and the amount spoken in full, so the
 * colour is never the only sign. CMP-08@ds FR 3 (design v2): the colour says better or worse (`better`), in the soft step
 * (`gain-soft`, `loss-soft`) up to 10 % and saturated above it; no change is `brand`. A line may break only after «·» and before the period. While amounts
 * are hidden (DS-18 item 4) the amount part is left out and percentages stay.
 */
export function Delta(props: DeltaProps) {
  const { t, locale } = useI18n();
  const { hidden } = useHideAmounts();
  const { amount, better = "up", ...rest } = props;
  const shown: DeltaInput = hidden || !amount ? rest : { ...rest, amount };
  if (hidden && shown.percent === undefined && shown.points === undefined)
    return (
      <span className="ws-delta ws-muted">
        <span aria-hidden="true">{HIDDEN_AMOUNT}</span>
        <span className="ws-visually-hidden">{t("amount.hidden")}</span>
      </span>
    );
  const { text, direction, label } = formatDelta(locale, shown);
  const tone = direction === "none" ? "none" : direction === better ? "good" : "bad";
  return (
    <span
      className={`ws-delta ws-tabular ${TONE[tone]}`}
      data-direction={direction}
      data-tone={tone}
      data-tier={changeTier(shown.percent)}
    >
      <span aria-hidden="true">
        {direction === "none" && text.startsWith(FLAT_V1) ? (
          <>
            <span className="ws-glyph-v1">{FLAT_V1}</span>
            <span className="ws-glyph-main">{FLAT_V2}</span>
            {text.slice(FLAT_V1.length)}
          </>
        ) : (
          text
        )}
      </span>
      <span className="ws-visually-hidden">{label}</span>
    </span>
  );
}
