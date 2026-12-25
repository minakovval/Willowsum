import { useCallback, useState } from "react";
import { useT } from "@willowsum/i18n";
import { ColumnPicker, type ColumnChoice } from "../columns/ColumnPicker.tsx";
import { Icon } from "../icons/Icon.tsx";
import { MenuButton, type MenuItem } from "../shell/MenuButton.tsx";
import { readStorage, writeStorage } from "../storage.ts";
import { useDesign } from "../theme/useDesign.ts";
import { ViewSwitch, type ViewOption } from "../viewswitch/ViewSwitch.tsx";

const COLUMNS_PREFIX = "ws.columns.";

/**
 * CMP-60@accounts «Вміст»: the hidden columns are remembered per list (`listKey`: «transactions», «accounts») and come
 * back after a reload. A saved key that is no longer a column is dropped; a required column is never hidden. The view
 * itself is remembered by `useStoredView` (CMP-58) under the same list key.
 */
export function useStoredColumns(listKey: string, columns: readonly ColumnChoice[]) {
  const valid = useCallback(
    (keys: readonly string[]) => new Set(keys.filter((k) => columns.some((c) => c.key === k && !c.required))),
    [columns],
  );
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => {
    try {
      const saved: unknown = JSON.parse(readStorage(COLUMNS_PREFIX + listKey) ?? "[]");
      return valid(Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : []);
    } catch {
      return new Set();
    }
  });
  const save = (next: ReadonlySet<string>) => {
    setHidden(next);
    writeStorage(COLUMNS_PREFIX + listKey, JSON.stringify([...next]));
  };
  const toggle = (key: string, visible: boolean) => {
    const next = new Set(hidden);
    if (visible) next.delete(key);
    else next.add(key);
    save(valid([...next]));
  };
  return { hidden, toggle, reset: () => save(new Set()) };
}

export interface ListToolbarControlsProps {
  views: readonly ViewOption[];
  view: string;
  onView: (id: string) => void;
  /** The view in which the list is a table: «Колонки» is shown only then, «Сортувати» only in the other. */
  tableView?: string;
  columns: readonly ColumnChoice[];
  hidden: ReadonlySet<string>;
  onToggleColumn: (key: string, visible: boolean) => void;
  onResetColumns: () => void;
  /** CMP-62 sort menu: its items, the text of the current sort and whether it differs from the default. */
  sort?: { items: readonly MenuItem[]; current: string; applied: boolean };
  /** The items of «Параметри» that the list gives (no item at all — no button). */
  options?: readonly MenuItem[];
  /** «Показати оригінальні валюти»: the item exists only while the feature is switched on by its flag. */
  /** Why the view switch is inactive (e.g. the data is not ready): the switch is disabled and the reason is in its tooltip. */
  viewDisabledReason?: string;
  originalCurrencies?: { enabled: boolean; checked: boolean; onToggle: () => void };
}

/**
 * CMP-60@accounts «Будова»: the quiet controls at the end of the list toolbar, composed of the shared pieces — the sort
 * menu (CMP-62: in the cards view; in the table view only in design v2, CMP-62@ds FR 1 — hidden by the `hidden`
 * attribute that the v2 stylesheet overrides), the ColumnPicker (CMP-63, only in the table view), and «Параметри», the
 * small «…». In design v2 the view (CMP-58) is a radio choice in that menu under «Вигляд» (CMP-32@ds FR 1); design v1
 * keeps the ViewSwitch group before it. Put it in `ListToolbar`'s `end`; ← and → walk through its buttons.
 */
export function ListToolbarControls(p: ListToolbarControlsProps) {
  const t = useT();
  const table = p.view === (p.tableView ?? "table");
  const [design, designRef] = useDesign();
  const [announced, setAnnounced] = useState("");
  const reason = p.viewDisabledReason;
  const viewItems: MenuItem[] =
    design === "v1" || p.views.length < 2
      ? []
      : p.views.map((v, i) => ({
          id: `view-${v.id}`,
          label: v.label,
          icon: v.icon,
          selected: v.id === p.view,
          disabled: reason !== undefined,
          ...(i === 0 ? { group: t("toolbar.view") } : {}),
          onSelect: () => {
            if (v.id === p.view) return;
            p.onView(v.id);
            setAnnounced(t("viewSwitch.shown", { view: v.label }));
          },
        }));
  const rest: MenuItem[] = [
    ...(p.originalCurrencies?.enabled
      ? [
          {
            id: "originals",
            label: t("tx.options.originalCurrencies"),
            icon: "money" as const,
            checked: p.originalCurrencies.checked,
            onSelect: p.originalCurrencies.onToggle,
          },
        ]
      : []),
    ...(p.options ?? []),
  ];
  const items: MenuItem[] = [
    ...viewItems,
    ...rest.map((item, i) => (i === 0 && viewItems.length > 0 ? { ...item, separator: true } : item)),
  ];
  return (
    <>
      {p.sort ? (
        <span className="ws-toolbar-sort" {...(table ? { hidden: true } : {})}>
          <MenuButton
            menuLabel={t("toolbar.sort")}
            ariaLabel={t("toolbar.sort.current", { value: p.sort.current })}
            title={t("toolbar.sort.current", { value: p.sort.current })}
            placement="down"
            align="end"
            className="ws-icon-button"
            items={p.sort.items}
          >
            <Icon name="sort" size={16} />
            {p.sort.applied ? (
              <span className="ws-toolbar-dot" data-testid="sort-dot" aria-hidden="true" />
            ) : null}
          </MenuButton>
        </span>
      ) : null}
      {table ? (
        <ColumnPicker
          columns={p.columns}
          hidden={p.hidden}
          onToggle={p.onToggleColumn}
          onReset={p.onResetColumns}
        />
      ) : null}
      {design === "v1" ? (
        <ViewSwitch
          variant="group"
          views={p.views}
          value={p.view}
          onChange={p.onView}
          disabled={reason !== undefined}
          {...(reason !== undefined ? { disabledReason: reason } : {})}
        />
      ) : null}
      {/* The status of a view chosen in «…»; design v1 has no view there and keeps only the hidden probe. */}
      {design === "v1" ? (
        <span ref={designRef} hidden />
      ) : (
        <span ref={designRef} className="ws-visually-hidden" role="status" aria-live="polite">
          {announced}
        </span>
      )}
      {items.length > 0 ? (
        <MenuButton
          menuLabel={t("tx.params")}
          ariaLabel={t("tx.params")}
          title={t("tx.params")}
          placement="down"
          align="end"
          className="ws-icon-button"
          items={items}
          note={viewItems.length > 0 ? reason : undefined}
        >
          <Icon name="options" size={16} inButton />
        </MenuButton>
      ) : null}
    </>
  );
}
