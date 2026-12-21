import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { useTabRow } from "./useTabRow.ts";

export interface TabItem {
  id: string;
  /** The name of the tab: one or two words. */
  label: string;
  /** A count shown in a pill after the label («Документи» 4); the consumer passes numbers only. */
  count?: number | undefined;
  /** The tab does nothing: grey, `aria-disabled`, skipped by the arrows. */
  disabled?: boolean | undefined;
  /** Why the tab is disabled: its tooltip, beside the grey label (colour is not the only sign). */
  disabledReason?: string | undefined;
}

/**
 * CMP-11@accounts «Вкладки картки»: a row of tabs over a 1 px divider; the selected tab has a 3 px `brand` underline and
 * weight 600 (so it is not told by colour alone); an optional count sits in a pill and is part of the accessible name
 * («Документи, 4»). `role="tablist"`, `role="tab"` with `aria-selected`, the panel `role="tabpanel"`; ← → move to the
 * neighbouring enabled tab and select it, Home and End to the first and the last, Tab goes to the panel. A disabled
 * tab ignores a click and the keys. A row that does not fit scrolls sideways.
 */
export function Tabs({
  label,
  tabs,
  selected,
  onSelect,
  panelId,
  children,
}: {
  /** The accessible name of the tab list. */
  label: string;
  tabs: readonly TabItem[];
  selected: string;
  onSelect: (id: string) => void;
  /** The id of the panel (`role="tabpanel"`), named by the selected tab. */
  panelId: string;
  children?: ReactNode;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  const tabId = (id: string) => `${panelId}-tab-${id}`;
  useTabRow(list, selected, { underline: true, tabs: tabs.map((tab) => tab.id).join() });

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const enabled = tabs.map((tab, i) => (tab.disabled ? -1 : i)).filter((i) => i >= 0);
    const at = enabled.indexOf(index);
    const next =
      e.key === "ArrowRight"
        ? enabled[(at + 1) % enabled.length]
        : e.key === "ArrowLeft"
          ? enabled[(at - 1 + enabled.length) % enabled.length]
          : e.key === "Home"
            ? enabled[0]
            : e.key === "End"
              ? enabled[enabled.length - 1]
              : undefined;
    if (next === undefined) return;
    e.preventDefault();
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    onSelect(tabs[next]!.id);
  };

  return (
    <>
      <div ref={list} className="ws-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab, index) => {
          const isSelected = tab.id === selected;
          const name = tab.count === undefined ? tab.label : `${tab.label}, ${String(tab.count)}`;
          return (
            <button
              key={tab.id}
              id={tabId(tab.id)}
              type="button"
              role="tab"
              className="ws-tab"
              aria-label={name}
              aria-selected={isSelected}
              aria-disabled={tab.disabled || undefined}
              aria-controls={isSelected ? panelId : undefined}
              title={tab.disabled ? tab.disabledReason : undefined}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => {
                if (!tab.disabled) onSelect(tab.id);
              }}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              <span className="ws-tab__label">{tab.label}</span>
              {tab.count === undefined ? null : (
                <span className="ws-tab__count" aria-hidden="true">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(selected)} className="ws-tabs-panel">
        {children}
      </div>
    </>
  );
}
