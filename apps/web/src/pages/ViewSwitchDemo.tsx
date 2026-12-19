import { useState, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { ErrorState, Skeleton, ViewSwitch, useStoredView, type ViewOption } from "@willowsum/ui";

/**
 * CMP-58@accounts ViewSwitch in the design-system gallery, on synthetic values: the same view button in two cards (a
 * long title wraps beside it), the icon group of a list, a card with one view (no switch), the inactive switch, and a
 * card whose data loads or has failed (the switch stays). The choice is remembered per card in this browser.
 */
export function ViewSwitchDemo() {
  const t = useT();
  const chartViews: ViewOption[] = [
    { id: "band", label: t("chart.view.band"), icon: "chart-stacked" },
    { id: "donut", label: t("chart.view.donut"), icon: "pie" },
    { id: "waterfall", label: t("chart.view.waterfall"), icon: "chart-waterfall" },
  ];
  const paceViews: ViewOption[] = [
    { id: "cumulative", label: t("chart.view.cumulative"), icon: "trend" },
    { id: "daily", label: t("chart.view.daily"), icon: "bars" },
    { id: "weekly", label: t("chart.view.weekly"), icon: "chart-view" },
  ];
  const listViews: ViewOption[] = [
    { id: "cards", label: t("viewSwitch.cards"), icon: "card" },
    { id: "table", label: t("viewSwitch.table"), icon: "table" },
  ];
  const [a, setA] = useStoredView("gallery.cardA", chartViews, "band");
  const [b, setB] = useStoredView("gallery.cardB", paceViews, "cumulative");
  const [list, setList] = useStoredView("gallery.list", listViews, "cards");
  const [loadingView, setLoadingView] = useStoredView("gallery.loading", chartViews, "band");
  const [errorView, setErrorView] = useStoredView("gallery.error", chartViews, "band");
  const [loading, setLoading] = useState(true);
  const area = (view: ViewOption[], id: string) => (
    <p className="gallery-view-switch__area ws-muted">
      {t("gallery.viewSwitch.content", { view: view.find((v) => v.id === id)?.label ?? id })}
    </p>
  );
  const card = (caseId: string, caption: string, title: string, head: ReactNode, body: ReactNode) => (
    <figure className="gallery-view-switch__case" data-case={caseId}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      <div className="ws-card">
        <div className="gallery-view-switch__head">
          <h3 className="ws-card-title gallery-view-switch__title">{title}</h3>
          {head}
        </div>
        {body}
      </div>
    </figure>
  );
  const noop = () => undefined;
  return (
    <div className="gallery-view-switch">
      <p className="ws-muted">{t("gallery.viewSwitch.intro")}</p>
      <div className="gallery-view-switch__grid">
        {card(
          "menu-a",
          t("viewSwitch.menu"),
          t("gallery.viewSwitch.cardA"),
          <ViewSwitch variant="menu" views={chartViews} value={a} onChange={setA} />,
          area(chartViews, a),
        )}
        {card(
          "menu-b",
          t("viewSwitch.menu"),
          t("gallery.viewSwitch.cardB"),
          <ViewSwitch variant="menu" views={paceViews} value={b} onChange={setB} />,
          area(paceViews, b),
        )}
        {card(
          "group",
          t("viewSwitch.group"),
          t("gallery.viewSwitch.listTitle"),
          <ViewSwitch variant="group" views={listViews} value={list} onChange={setList} />,
          area(listViews, list),
        )}
        {card(
          "single",
          t("gallery.viewSwitch.single"),
          t("gallery.viewSwitch.cardA"),
          <ViewSwitch variant="menu" views={chartViews.slice(0, 1)} value="band" onChange={noop} />,
          area(chartViews, "band"),
        )}
        {card(
          "disabled",
          t("gallery.viewSwitch.disabled"),
          t("gallery.viewSwitch.cardB"),
          <ViewSwitch
            variant="menu"
            views={paceViews}
            value="cumulative"
            onChange={noop}
            disabled
            disabledReason={t("gallery.viewSwitch.disabledReason")}
          />,
          area(paceViews, "cumulative"),
        )}
        {card(
          "loading",
          t("gallery.viewSwitch.loading"),
          t("gallery.viewSwitch.cardA"),
          <ViewSwitch
            variant="menu"
            views={chartViews}
            value={loadingView}
            onChange={(id) => {
              setLoadingView(id);
              setLoading(true);
            }}
          />,
          loading ? <Skeleton variant="block" height={96} slow /> : area(chartViews, loadingView),
        )}
        {card(
          "error",
          t("gallery.viewSwitch.error"),
          t("gallery.viewSwitch.cardA"),
          <ViewSwitch variant="menu" views={chartViews} value={errorView} onChange={setErrorView} />,
          <ErrorState
            placement="block"
            text={t("gallery.viewSwitch.errorText")}
            code="CF-503"
            onRetry={noop}
          />,
        )}
        {card(
          "long",
          t("gallery.viewSwitch.long").slice(0, 40),
          t("gallery.viewSwitch.long"),
          <ViewSwitch variant="menu" views={chartViews} value={a} onChange={setA} />,
          area(chartViews, a),
        )}
      </div>
    </div>
  );
}
