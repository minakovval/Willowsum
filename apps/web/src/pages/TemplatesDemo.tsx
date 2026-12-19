import { useT } from "@willowsum/i18n";
import {
  Button,
  CardHeader,
  EmptyState,
  LabelValueGrid,
  PageHeaderTemplate,
  type MenuItem,
} from "@willowsum/ui";
import { GALLERY_TOKENS_PATH } from "../routing/routes.ts";
import { TemplatesListDemo } from "./TemplatesListDemo.tsx";

/** DS-24@ui-base (R1): the page templates in every state, on synthetic values. */
export function TemplatesDemo() {
  const t = useT();
  const menu: MenuItem[] = [
    { id: "rules", label: t("gallery.templates.menu.rules"), icon: "note" },
    { id: "history", label: t("gallery.templates.menu.history"), icon: "download" },
    { id: "delete", label: t("gallery.templates.menu.delete"), icon: "trash", danger: true },
  ];
  const tabIds = ["plan", "compare", "trend"] as const;
  const noop = () => undefined;
  return (
    <div className="gallery-templates">
      <p className="ws-muted">{t("gallery.templates.intro")}</p>

      <figure data-case="header">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.header")}</figcaption>
        <PageHeaderTemplate
          as="h2"
          title={t("gallery.templates.pageTitle")}
          subtitle={t("gallery.templates.subtitle")}
          actions={<Button label={t("gallery.templates.add")} variant="primary" />}
          more={menu}
          tabs={{
            label: t("gallery.templates.tabsLabel"),
            panelId: "g-templates-panel",
            selected: "plan",
            items: tabIds.map((id) => ({
              id,
              label: t(`gallery.templates.tab.${id}`),
              href: `#${GALLERY_TOKENS_PATH}`,
            })),
          }}
        >
          <p className="ws-muted">{t("gallery.templates.panel")}</p>
        </PageHeaderTemplate>
      </figure>
      <figure data-case="header-long">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.headerLong")}</figcaption>
        <PageHeaderTemplate
          as="h2"
          title={t("gallery.templates.longTitle")}
          actions={<Button label={t("gallery.templates.add")} variant="primary" />}
          more={menu}
        />
      </figure>
      <figure data-case="header-disabled">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.headerDisabled")}</figcaption>
        <PageHeaderTemplate
          as="h2"
          title={t("gallery.templates.pageTitle")}
          actions={
            <Button
              label={t("gallery.templates.save")}
              variant="primary"
              disabled
              disabledReason={t("gallery.templates.disabledReason")}
            />
          }
        />
      </figure>
      <figure data-case="header-loading">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.headerLoading")}</figcaption>
        <PageHeaderTemplate as="h2" title={t("gallery.templates.pageTitle")} loading />
      </figure>

      <figure data-case="label-value">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.labelValue")}</figcaption>
        <LabelValueGrid
          label={t("gallery.templates.lv.listLabel")}
          items={[
            {
              id: "name",
              label: t("gallery.templates.lv.name"),
              value: t("gallery.templates.lv.nameValue"),
              edit: { label: t("gallery.templates.lv.editName"), onClick: noop },
            },
            {
              id: "currency",
              label: t("gallery.templates.lv.currency"),
              value: t("gallery.templates.lv.currencyValue"),
            },
            {
              id: "note",
              label: t("gallery.templates.lv.note"),
              edit: { label: t("gallery.templates.lv.editNote"), onClick: noop },
            },
            { id: "long", label: t("gallery.templates.lv.long"), value: t("gallery.templates.lv.longValue") },
            {
              id: "owner",
              label: t("gallery.templates.lv.owner"),
              value: t("gallery.templates.lv.ownerValue"),
              edit: {
                label: t("gallery.templates.lv.editOwner"),
                onClick: noop,
                disabledReason: t("gallery.templates.lv.ownerReason"),
              },
            },
          ]}
        />
        <LabelValueGrid
          label={t("gallery.templates.lv.listLabel")}
          loading
          items={[
            { id: "a", label: "" },
            { id: "b", label: "" },
          ]}
        />
      </figure>

      <figure data-case="card-header">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.cardHeader")}</figcaption>
        <CardHeader
          level={3}
          title={t("gallery.templates.card.title")}
          actions={<Button label={t("gallery.templates.add")} size="sm" />}
          more={menu}
        />
        <CardHeader level={3} title={t("gallery.templates.card.long")} more={menu} />
      </figure>

      <figure data-case="empty">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.empty")}</figcaption>
        <EmptyState
          headingLevel={3}
          title={t("gallery.templates.emptyTitle")}
          text={t("gallery.templates.emptyText")}
          icon="goals"
          primary={{ label: t("gallery.templates.emptyAction"), onClick: noop }}
        />
      </figure>
      <figure data-case="empty-no-rights">
        <figcaption className="ws-text-label ws-muted">{t("gallery.templates.emptyNoRights")}</figcaption>
        <EmptyState
          headingLevel={3}
          title={t("gallery.templates.emptyTitle")}
          text={t("gallery.templates.emptyNoRightsText")}
          primary={{ label: t("gallery.templates.emptyAction"), allowed: false }}
        />
      </figure>
      <TemplatesListDemo />
    </div>
  );
}
