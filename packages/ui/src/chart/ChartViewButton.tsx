import { useI18n, type MessageKey } from "@willowsum/i18n";
import { IconButton } from "../icons/IconButton.tsx";
import type { IconName } from "../icons/Icon.tsx";

/** The default views of the charts in the PoC: each chart has exactly one (owner's decision 2026-11-04). */
export const CHART_VIEWS = ["bars", "band", "lines", "chart"] as const;
export type ChartView = (typeof CHART_VIEWS)[number];

const VIEW: Record<ChartView, { name: MessageKey; icon: IconName }> = {
  bars: { name: "chart.view.bars", icon: "bars" },
  band: { name: "chart.view.band", icon: "bars" },
  lines: { name: "chart.view.lines", icon: "trend" },
  chart: { name: "chart.view.chart", icon: "trend" },
};

/**
 * DS-01@PoC FR27: the view button in a chart card's header — a compact 28 × 28 px CMP-59 icon button (hit area
 * 44 × 44 px) with the icon of the chart's one view. It is not a view switch: it is shown inactive
 * (`aria-disabled="true"`, kept in the focus order so its tooltip still shows on hover and focus), opens no view
 * menu, and its tooltip and accessible name name only the current view: «Вигляд: Стовпчики».
 */
export function ChartViewButton({ view }: { view: ChartView }) {
  const { t } = useI18n();
  const { name, icon } = VIEW[view];
  return (
    <IconButton
      icon={icon}
      label={t("chart.view", { view: t(name) })}
      className="ws-chart-view"
      aria-disabled
      onClick={(e) => e.preventDefault()}
    />
  );
}
