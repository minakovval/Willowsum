import { useI18n } from "@willowsum/i18n";
import { Segmented } from "../segmented/Segmented.tsx";

export const CHART_PERIODS = ["1m", "3m", "1y", "all"] as const;
export type ChartPeriod = (typeof CHART_PERIODS)[number];

/**
 * CHT-01@PoC FR 12: the one period switch of every chart in time — a segmented group «1М · 3М · 1Р · Усе» (CMP-12) with
 * the chosen option marked, and beside it the label of the change that names the chosen period («за 3 місяці»).
 * The screen gives the default. The texts of the options are the `trend.range.*` ones of the canvas board «Тренд · Тексти».
 */
export function PeriodSwitch({
  value,
  onChange,
  showChangeLabel = true,
}: {
  value: ChartPeriod;
  onChange: (value: ChartPeriod) => void;
  showChangeLabel?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="ws-period-switch">
      <Segmented
        legend={t("trend.range.label")}
        options={CHART_PERIODS.map((p) => ({ value: p, label: t(`trend.range.${p}`) }))}
        value={value}
        variant="quiet"
        onChange={(v) => onChange(v as ChartPeriod)}
      />
      {showChangeLabel ? <span className="ws-muted">{t(`chart.period.change.${value}`)}</span> : null}
    </div>
  );
}
