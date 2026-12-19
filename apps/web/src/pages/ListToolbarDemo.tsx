import { useState, type ComponentProps } from "react";
import { useT } from "@willowsum/i18n";
import {
  Field,
  Icon,
  ListToolbar,
  ListToolbarControls,
  MenuButton,
  useStoredColumns,
  useStoredView,
  type ColumnChoice,
  type MenuItem,
  type ViewOption,
} from "@willowsum/ui";

/**
 * CMP-60@PoC Toolbar in the design-system gallery, on synthetic values: the search field without a shown label and
 * the icon button «Параметри» with its menu; ← and → move between them, the number of results is announced.
 */
export function ListToolbarDemo() {
  const t = useT();
  const [query, setQuery] = useState("");
  const [option, setOption] = useState(false);
  return (
    <div className="ws-card" data-case="toolbar">
      <ListToolbar
        label={t("tx.toolbar")}
        status={query ? t("gallery.toolbar.found") : undefined}
        end={
          <MenuButton
            menuLabel={t("tx.options")}
            ariaLabel={t("tx.options")}
            title={t("tx.options")}
            placement="down"
            align="end"
            className="ws-icon-button"
            items={[
              {
                id: "originals",
                label: t("tx.options.originalCurrencies"),
                icon: "money",
                checked: option,
                onSelect: () => setOption((v) => !v),
              },
            ]}
          >
            <Icon name="options" size={16} inButton />
          </MenuButton>
        }
      >
        <Field
          label={t("tx.search.label")}
          labelHidden
          type="search"
          size="search"
          value={query}
          onChange={setQuery}
          placeholder={t("tx.search.placeholder")}
          prefix={<Icon name="search" size={16} />}
        />
      </ListToolbar>
    </div>
  );
}

/**
 * CMP-60@accounts: the whole toolbar composed of CMP-58, CMP-62 and CMP-63, in its states on synthetic values: the table
 * view, the cards view, one view with no options, the inactive view switch and the flag of «Показати оригінальні
 * валюти». The view and the hidden columns are remembered per list in this browser.
 */
export function ListToolbarFullDemo() {
  const t = useT();
  const views: ViewOption[] = [
    { id: "cards", label: t("viewSwitch.cards"), icon: "card" },
    { id: "table", label: t("viewSwitch.table"), icon: "table" },
  ];
  const columns: ColumnChoice[] = [
    { key: "name", label: t("gallery.columnPicker.col.name"), required: true },
    { key: "category", label: t("gallery.columnPicker.col.category") },
    { key: "account", label: t("gallery.columnPicker.col.account") },
    { key: "long", label: t("gallery.toolbar.long") },
  ];
  const [view, setView] = useStoredView("gallery.toolbar", views, "table");
  const cols = useStoredColumns("gallery.toolbar", columns);
  const [sorted, setSorted] = useState(true);
  const [original, setOriginal] = useState(false);
  const sortItems: MenuItem[] = [
    {
      id: "when",
      label: t("gallery.toolbar.sortOption"),
      icon: "sort",
      checked: sorted,
      onSelect: () => setSorted(true),
    },
  ];
  const noop = () => undefined;
  const bar = (
    caseId: string,
    caption: string,
    controls: Partial<ComponentProps<typeof ListToolbarControls>>,
  ) => (
    <figure data-case={caseId} key={caseId}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      <div className="ws-card">
        <ListToolbar
          label={t("tx.toolbar")}
          end={
            <ListToolbarControls
              views={views}
              view="table"
              onView={noop}
              columns={columns}
              hidden={cols.hidden}
              onToggleColumn={cols.toggle}
              onResetColumns={cols.reset}
              {...controls}
            />
          }
        >
          <Field
            label={t("tx.search.label")}
            labelHidden
            type="search"
            size="search"
            value=""
            onChange={noop}
            placeholder={t("tx.search.placeholder")}
            prefix={<Icon name="search" size={16} />}
          />
        </ListToolbar>
      </div>
    </figure>
  );
  const sort = { items: sortItems, current: t("gallery.toolbar.sortValue"), applied: sorted };
  return (
    <div className="gallery-toolbar-full">
      {bar("full", t("gallery.toolbar.full"), {
        view,
        onView: setView,
        sort,
        options: [{ id: "closed", label: t("gallery.toolbar.sortOption"), icon: "money", onSelect: noop }],
      })}
      {bar("cards", t("gallery.toolbar.cards"), { view: "cards", sort })}
      {bar("one", t("gallery.toolbar.one"), { views: [views[1]!] })}
      {bar("disabled", t("gallery.toolbar.disabled"), {
        viewDisabledReason: t("gallery.toolbar.disabledReason"),
      })}
      {bar("flag", t("gallery.toolbar.flag"), {
        originalCurrencies: { enabled: true, checked: original, onToggle: () => setOriginal((v) => !v) },
      })}
    </div>
  );
}
