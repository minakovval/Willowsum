import { useCallback, useState, type KeyboardEvent } from "react";
import { useT } from "@willowsum/i18n";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { MenuButton } from "../shell/MenuButton.tsx";
import { readStorage, writeStorage } from "../storage.ts";
import { Tooltip } from "../tooltip/Tooltip.tsx";

export interface ViewOption {
  /** A stable id; it is what is remembered. */
  id: string;
  /** The name: one word or a short phrase («Смуга», «Картки»). */
  label: string;
  /** The icon of this view: in the menu next to the name, or on the button of the group. */
  icon: IconName;
  /** A view that is planned but not built yet: it stays in the menu, greyed, and cannot be picked. */
  disabled?: boolean;
}

const STORAGE_PREFIX = "ws.view.";

/**
 * CMP-58@accounts «Вміст»: the choice is remembered per card or list (`storageKey`: «cashflow.income», «transactions»)
 * and survives a reload. A remembered view that is no longer among the available ones gives way to the default
 * (EC1). The space has one user in this release, so the key holds no user part (roles come in the MVP).
 */
export function useStoredView(storageKey: string, views: readonly ViewOption[], fallback: string) {
  const available = (id: string | null) => (id !== null && views.some((v) => v.id === id) ? id : null);
  const [value, setValue] = useState(() => available(readStorage(STORAGE_PREFIX + storageKey)) ?? fallback);
  const current = available(value) ?? fallback;
  const choose = useCallback(
    (id: string) => {
      setValue(id);
      writeStorage(STORAGE_PREFIX + storageKey, id);
    },
    [storageKey],
  );
  return [current, choose] as const;
}

/**
 * CMP-58@accounts ViewSwitch: the quiet view switch in the corner of a chart card or a list toolbar. It is not shown
 * when fewer than two views are available (AC7). `menu` — one icon button (always the same icon, 28 × 28 px, 44 × 44 px
 * hit area) whose menu lists the views with their icons and a check at the current one; `group` — icon-only radio
 * buttons for a list («Картки / Таблиця»). A polite live region announces «Показано: <назва>» after a change. Changing
 * the view never changes the size of the card: the consumer swaps only the content of its data area (a skeleton until
 * the new view is ready); the switch stays available while the data loads or has failed (EC2, EC3).
 */
export function ViewSwitch({
  variant,
  views,
  value,
  onChange,
  label,
  disabled = false,
  disabledReason,
  note,
}: {
  variant: "menu" | "group";
  views: readonly ViewOption[];
  value: string;
  onChange: (id: string) => void;
  /** `group`: the accessible name of the group (default «Показати як»); `menu`: the name of the menu. */
  label?: string;
  disabled?: boolean;
  /** Why the switch is inactive: added to its tooltip. */
  disabledReason?: string;
  /** `menu`: the line under the items, why some of them cannot be picked. */
  note?: string;
}) {
  const t = useT();
  const [announced, setAnnounced] = useState("");
  if (views.length < 2) return null;
  const current = views.find((v) => v.id === value) ?? views[0]!;
  const choose = (view: ViewOption) => {
    if (disabled || view.disabled) return;
    onChange(view.id);
    // The text changes only when the view changes; a repeated choice of the same view is not announced again.
    if (view.id !== current.id) setAnnounced(t("viewSwitch.shown", { view: view.label }));
  };
  const live = (
    <span className="ws-visually-hidden" role="status" aria-live="polite">
      {announced}
    </span>
  );

  if (variant === "menu") {
    const name = t("chart.view", { view: current.label });
    const tip = disabled && disabledReason ? `${name} · ${disabledReason}` : name;
    return (
      <span className="ws-view-switch" data-variant="menu" data-disabled={disabled || undefined}>
        {disabled ? (
          <Tooltip text={tip}>
            <button
              type="button"
              className="ws-view-button"
              aria-haspopup="menu"
              aria-expanded={false}
              aria-disabled="true"
              aria-label={name}
              onClick={(e) => e.preventDefault()}
            >
              <Icon name="chart-view" size={16} inButton />
            </button>
          </Tooltip>
        ) : (
          <MenuButton
            menuLabel={label ?? t("viewSwitch.menu")}
            ariaLabel={name}
            tooltip={tip}
            placement="down"
            align="end"
            note={note}
            className="ws-view-button"
            items={views.map((v) => ({
              id: v.id,
              label: v.label,
              icon: v.icon,
              selected: v.id === current.id,
              disabled: v.disabled ?? false,
              onSelect: () => choose(v),
            }))}
          >
            <Icon name="chart-view" size={16} inButton />
          </MenuButton>
        )}
        {live}
      </span>
    );
  }

  const index = views.findIndex((v) => v.id === current.id);
  const move = (e: KeyboardEvent<HTMLElement>) => {
    const last = views.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (index + 1) % views.length
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (index - 1 + views.length) % views.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    choose(views[next]!);
    e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <span className="ws-view-switch" data-variant="group" data-disabled={disabled || undefined}>
      <span role="radiogroup" aria-label={label ?? t("viewSwitch.group")} className="ws-view-group">
        {views.map((v) => (
          <Tooltip key={v.id} text={disabled && disabledReason ? `${v.label} · ${disabledReason}` : v.label}>
            <button
              type="button"
              role="radio"
              aria-checked={v.id === current.id}
              aria-label={v.label}
              aria-disabled={disabled || undefined}
              tabIndex={v.id === current.id ? 0 : -1}
              className="ws-view-button"
              onClick={() => choose(v)}
              onKeyDown={move}
            >
              <Icon name={v.icon} size={16} inButton />
            </button>
          </Tooltip>
        ))}
      </span>
      {live}
    </span>
  );
}
