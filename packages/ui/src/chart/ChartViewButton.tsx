import { useT, type MessageKey } from "@willowsum/i18n";
import type { IconName } from "../icons/Icon.tsx";
import { ViewSwitch } from "../viewswitch/ViewSwitch.tsx";

const VIEW = {
  bars: { name: "chart.view.bars", icon: "bars" },
  lines: { name: "chart.view.lines", icon: "trend" },
  band: { name: "chart.view.band", icon: "chart-stacked" },
  donut: { name: "chart.view.donut", icon: "pie" },
  waterfall: { name: "chart.view.waterfall", icon: "chart-waterfall" },
  deviation: { name: "chart.view.deviation", icon: "deviation" },
} as const satisfies Record<string, { name: MessageKey; icon: IconName }>;
export type ChartView = keyof typeof VIEW;

/**
 * DS-01@PoC FR27: the view button in a chart card's header (CMP-58 «menu»). The first view is the one the chart has;
 * the rest are planned: they stand in the menu greyed and cannot be picked (owner's decision 2026-12-29).
 */
export function ChartViewButton({ views }: { views: readonly [ChartView, ChartView, ...ChartView[]] }) {
  const t = useT();
  return (
    <ViewSwitch
      variant="menu"
      value={views[0]}
      onChange={() => undefined}
      note={t("chart.view.planned")}
      views={views.map((id, i) => ({ id, label: t(VIEW[id].name), icon: VIEW[id].icon, disabled: i > 0 }))}
    />
  );
}
