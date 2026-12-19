import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { Skeleton, Tabs, type TabItem } from "@willowsum/ui";

/**
 * CMP-11@accounts «Вкладки картки» in the design-system gallery, on synthetic values: the selected tab with its underline,
 * a tab with a count pill, a disabled tab with its reason, a very long label, and the panel while its content loads
 * (a skeleton; the tabs stay available). Focus is shown by the keyboard: Tab to the row, then the arrows.
 */
export function TabsDemo() {
  const t = useT();
  const [selected, setSelected] = useState("documents");
  const [loading, setLoading] = useState("documents");
  const tabs: TabItem[] = [
    { id: "overview", label: t("gallery.tabs.card.overview") },
    { id: "documents", label: t("gallery.tabs.card.docs"), count: 4 },
    {
      id: "history",
      label: t("gallery.tabs.card.history"),
      disabled: true,
      disabledReason: t("gallery.tabs.card.disabledReason"),
    },
    { id: "long", label: t("gallery.tabs.card.long"), count: 12480 },
  ];
  const name = (id: string) => tabs.find((tab) => tab.id === id)?.label ?? id;
  return (
    <div className="gallery-tabs">
      <figure className="gallery-tabs__case" data-case="tabs-card">
        <figcaption className="ws-text-label ws-muted">{t("gallery.tabs.card.caption")}</figcaption>
        <Tabs
          label={t("gallery.tabs.card.label")}
          tabs={tabs}
          selected={selected}
          onSelect={setSelected}
          panelId="g-tabs-card"
        >
          <p className="ws-muted">{t("gallery.tabs.card.panel", { tab: name(selected) })}</p>
        </Tabs>
      </figure>
      <figure className="gallery-tabs__case" data-case="tabs-loading">
        <figcaption className="ws-text-label ws-muted">{t("gallery.tabs.card.loading")}</figcaption>
        <Tabs
          label={t("gallery.tabs.card.label")}
          tabs={tabs}
          selected={loading}
          onSelect={setLoading}
          panelId="g-tabs-loading"
        >
          <Skeleton variant="row" lines={2} slow />
        </Tabs>
      </figure>
    </div>
  );
}
