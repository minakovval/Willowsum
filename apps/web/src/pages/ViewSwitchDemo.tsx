import { useState, type ReactNode } from "react";
import { formatDate, formatMoney, useI18n } from "@willowsum/i18n";
import {
  Amount,
  BarChart,
  ErrorState,
  LineChart,
  ListRow,
  Skeleton,
  Table,
  ViewSwitch,
  useStoredView,
  type ViewOption,
} from "@willowsum/ui";

/**
 * CMP-58@accounts ViewSwitch in the design-system gallery, on synthetic values: the same view button in two cards (a
 * long title wraps beside it), the icon group of a list, a card with one view (no switch), the inactive switch, and a
 * card whose data loads or has failed (the switch stays). The choice is remembered per card in this browser.
 */
const CHART_HEIGHT = 160;
/** Invented values: the content of each view is real, so switching visibly changes the card. */
const SHARES = [
  ["gallery.charts.catFood", "820.00"],
  ["gallery.charts.catTransport", "310.00"],
  ["gallery.charts.catCafe", "240.00"],
] as const;
const DAYS = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"] as const;
const DAILY = ["48.00", "92.00", "31.00", "120.00", "67.00"];
const CUMULATIVE = ["48.00", "140.00", "171.00", "291.00", "358.00"];
const WEEKS = ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22"] as const;
const WEEKLY = ["358.00", "412.00", "297.00", "505.00"];
const ACCOUNTS = [
  ["gallery.table.acc1", "1840.00"],
  ["gallery.table.acc3", "5200.00"],
  ["gallery.table.acc5", "95.00"],
] as const;

export function ViewSwitchDemo() {
  const { t, locale } = useI18n();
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
  const columns = (dates: readonly string[]) =>
    dates.map((date) => {
      const full = formatDate(locale, date);
      // The axis has no room for the year; the tooltip keeps the full date.
      return { id: date, label: full.replace(/,? \d{4}( р\.)?$/, ""), full };
    });
  const bars = (label: string, dates: readonly string[], values: readonly string[]) => (
    <BarChart
      label={label}
      currency="EUR"
      height={CHART_HEIGHT}
      categories={columns(dates)}
      series={[{ id: "s", name: t("gallery.viewSwitch.cardB"), values }]}
    />
  );
  const rowList = (rows: readonly (readonly [Parameters<typeof t>[0], string])[]) => (
    <div>
      {rows.map(([name, value]) => (
        <ListRow key={name} title={t(name)} amount={{ value, currency: "EUR" }} />
      ))}
    </div>
  );
  const categories = SHARES.map(([name]) => ({ id: name, label: t(name), full: t(name) }));
  const content = (id: string): ReactNode => {
    switch (id) {
      case "band":
        return (
          <BarChart
            label={t("chart.view.band")}
            currency="EUR"
            mode="percent"
            height={CHART_HEIGHT}
            categories={columns(WEEKS.slice(0, 3))}
            series={SHARES.map(([name, value]) => ({
              id: name,
              name: t(name),
              values: [value, value, value],
            }))}
            legend
          />
        );
      // The product has no donut chart yet: the same shares as rows.
      case "donut":
        return rowList(SHARES);
      case "waterfall":
        return (
          <BarChart
            label={t("chart.view.waterfall")}
            currency="EUR"
            height={CHART_HEIGHT}
            categories={categories}
            series={[{ id: "s", name: t("chart.view.waterfall"), values: ["820.00", "-310.00", "240.00"] }]}
          />
        );
      case "cumulative":
        return (
          <LineChart
            label={t("chart.view.cumulative")}
            currency="EUR"
            height={CHART_HEIGHT}
            series={[
              {
                id: "s",
                name: t("gallery.viewSwitch.cardB"),
                points: DAYS.map((date, i) => ({ date, value: CUMULATIVE[i] ?? "0" })),
              },
            ]}
          />
        );
      case "daily":
        return bars(t("chart.view.daily"), DAYS, DAILY);
      case "weekly":
        return bars(t("chart.view.weekly"), WEEKS, WEEKLY);
      case "table":
        return (
          <Table
            flat
            caption={t("gallery.table.caption")}
            columns={[
              { key: "name", label: t("gallery.table.colName"), width: "60%" },
              { key: "value", label: t("gallery.table.colValue"), type: "amount", width: "40%" },
            ]}
            rows={ACCOUNTS.map(([name, value]) => ({
              id: name,
              cells: { name: t(name), value: <Amount value={formatMoney(locale, value, "EUR")} /> },
            }))}
          />
        );
      default:
        return rowList(ACCOUNTS);
    }
  };
  // The content sits straight in the card, as a chart does on a screen; `view` names what is shown.
  const card = (
    caseId: string,
    caption: string,
    title: string,
    head: ReactNode,
    body: ReactNode,
    view?: string,
  ) => (
    <figure className="gallery-view-switch__case" data-case={caseId}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      <div className="ws-card" data-view={view}>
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
          content(a),
          a,
        )}
        {card(
          "menu-b",
          t("viewSwitch.menu"),
          t("gallery.viewSwitch.cardB"),
          <ViewSwitch variant="menu" views={paceViews} value={b} onChange={setB} />,
          content(b),
          b,
        )}
        {card(
          "group",
          t("viewSwitch.group"),
          t("gallery.viewSwitch.listTitle"),
          <ViewSwitch variant="group" views={listViews} value={list} onChange={setList} />,
          content(list),
          list,
        )}
        {card(
          "single",
          t("gallery.viewSwitch.single"),
          t("gallery.viewSwitch.cardA"),
          <ViewSwitch variant="menu" views={chartViews.slice(0, 1)} value="band" onChange={noop} />,
          content("band"),
          "band",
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
          content("cumulative"),
          "cumulative",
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
          loading ? <Skeleton variant="block" height={96} slow /> : content(loadingView),
          loading ? undefined : loadingView,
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
          t("viewSwitch.menu"),
          t("gallery.viewSwitch.long"),
          <ViewSwitch variant="menu" views={chartViews} value={a} onChange={setA} />,
          content(a),
          a,
        )}
      </div>
    </div>
  );
}
