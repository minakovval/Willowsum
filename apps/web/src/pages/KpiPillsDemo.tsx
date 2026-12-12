import { useState } from "react";
import { currencySymbolOf, formatMoney, useI18n } from "@willowsum/i18n";
import { formatCompactAmount, KpiTile, KpiTileRow, PillTabs, type KpiRowItem } from "@willowsum/ui";

/**
 * CMP-70@main-flows and CMP-65@main-flows in the design-system gallery, on synthetic values: a row of four toggle
 * tiles (one open at a time), the tile in every state, and the pill tabs with a count, a disabled pill and a long name.
 */
function useMoney() {
  const { locale, t } = useI18n();
  const full = (value: string) => formatMoney(locale, value, "EUR", { digits: 0 });
  const short = (value: string) =>
    formatCompactAmount({ value, currency: currencySymbolOf(locale, "EUR"), locale });
  const delta = (value: string, percent: string) => ({
    amount: { value, currency: "EUR" },
    percent,
    period: "month" as const,
  });
  const name = (label: string, value: string, change: string, up: boolean) =>
    t("gallery.kpi.name", {
      label,
      value: full(value),
      change: t(up ? "gallery.kpi.nameUp" : "gallery.kpi.nameDown", {
        amount: full(change.replace("-", "")),
        percent: percent(locale, "3.2"),
      }),
    });
  return { full, short, delta, name };
}

const percent = (locale: string, p: string) => `${locale === "en" ? p : p.replace(".", ",")} %`;

export function KpiTileDemo() {
  const { t } = useI18n();
  const { full, short, delta, name } = useMoney();
  const row: KpiRowItem[] = [
    {
      id: "nw",
      label: t("gallery.kpi.netWorth"),
      icon: "money",
      value: full("845100"),
      compact: short("845100"),
      delta: delta("26200", "3.2"),
      name: name(t("gallery.kpi.netWorth"), "845100", "26200", true),
      detail: <p>{t("gallery.kpi.detail", { label: t("gallery.kpi.netWorth") })}</p>,
    },
    {
      id: "sp",
      label: t("gallery.kpi.spending"),
      icon: "card",
      value: full("2140"),
      compact: short("2140"),
      lowerIsBetter: true,
      delta: delta("-180", "3.2"),
      name: name(t("gallery.kpi.spending"), "2140", "-180", false),
      detail: <p>{t("gallery.kpi.detail", { label: t("gallery.kpi.spending") })}</p>,
    },
    {
      id: "sv",
      label: t("gallery.kpi.savings"),
      icon: "goals",
      value: full("12450000"),
      compact: short("12450000"),
      delta: delta("26200", "3.2"),
      name: name(t("gallery.kpi.savings"), "12450000", "26200", true),
      detail: <p>{t("gallery.kpi.detail", { label: t("gallery.kpi.savings") })}</p>,
    },
    {
      id: "fr",
      label: t("gallery.kpi.free"),
      icon: "cash",
      value: full("5300"),
      compact: short("5300"),
      name: full("5300"),
    },
  ];
  const state = (
    key: "ready" | "loading" | "empty" | "error" | "stale" | "link" | "long",
    tile: React.ReactNode,
  ) => (
    <div key={key}>
      <p className="ws-text-label ws-muted">{t(`gallery.kpi.state.${key}`)}</p>
      {tile}
    </div>
  );
  const base = {
    label: t("gallery.kpi.netWorth"),
    icon: "money" as const,
    value: full("845100"),
    compact: short("845100"),
    delta: delta("26200", "3.2"),
    name: name(t("gallery.kpi.netWorth"), "845100", "26200", true),
  };
  return (
    <div className="gallery-kpi">
      <p className="ws-muted">{t("gallery.kpi.intro")}</p>
      <KpiTileRow label={t("gallery.kpi.row")} tiles={row} />
      <h3>{t("gallery.kpi.states")}</h3>
      <div
        className="gallery-kpi__states"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
          gap: "var(--ws-space-4)",
        }}
      >
        {state("ready", <KpiTile {...base} />)}
        {state("loading", <KpiTile {...base} state="loading" />)}
        {state("empty", <KpiTile {...base} state="empty" emptyText={t("gallery.kpi.empty")} />)}
        {state("error", <KpiTile {...base} state="error" onRetry={() => undefined} />)}
        {state("stale", <KpiTile {...base} staleText={t("gallery.kpi.stale")} />)}
        {state("link", <KpiTile {...base} href="#/gallery/tokens" />)}
        {state(
          "long",
          <KpiTile
            {...base}
            label={t("gallery.kpi.longLabel")}
            value={full("12345678901.00")}
            compact={short("12345678901.00")}
          />,
        )}
      </div>
    </div>
  );
}

export function PillTabsDemo() {
  const { t } = useI18n();
  const [selected, setSelected] = useState("all");
  const types = {
    all: t("gallery.pills.all"),
    property: t("gallery.pills.property"),
    vehicle: t("gallery.pills.vehicle"),
    art: t("gallery.pills.art"),
    long: t("gallery.pills.long"),
  };
  return (
    <div className="gallery-pills">
      <p className="ws-muted">{t("gallery.pills.intro")}</p>
      <PillTabs
        label={t("gallery.pills.label")}
        tabs={[
          { id: "all", label: types.all, count: 9 },
          { id: "property", label: types.property, count: 3 },
          { id: "vehicle", label: types.vehicle, count: 5 },
          { id: "art", label: types.art, count: 0, disabled: true },
          { id: "long", label: types.long, count: 1 },
        ]}
        selected={selected}
        onSelect={setSelected}
      >
        <p>{t("gallery.pills.shown", { type: types[selected as keyof typeof types] })}</p>
      </PillTabs>
      <h4>{t("gallery.pills.state.loading")}</h4>
      <PillTabs
        label={t("gallery.pills.label")}
        tabs={[
          { id: "all", label: types.all, count: 9 },
          { id: "property", label: types.property, count: 3 },
        ]}
        selected="property"
        onSelect={() => {}}
        loading
      >
        {null}
      </PillTabs>
    </div>
  );
}
