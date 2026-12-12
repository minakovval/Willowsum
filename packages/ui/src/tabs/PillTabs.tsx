import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Skeleton } from "../skeleton/Skeleton.tsx";

export interface PillTab {
  id: string;
  /** A noun in the plural, at most 20 characters. */
  label: string;
  /** The real number of records the member sees; part of the accessible name («Нерухомість, 3»). */
  count?: number | undefined;
  /** A type with no records, when configured so. */
  disabled?: boolean | undefined;
}

/**
 * CMP-65@main-flows: the pill tabs that filter a list («Усі», «Нерухомість», «Транспорт»). Exactly one is selected;
 * the choice only changes what is shown, not state kept by the list. `role="tablist"`, `role="tab"` with
 * `aria-selected`; ← → move focus and choice (skipping disabled ones), Home and End go to the first and the last. The
 * list below is the `tabpanel` of the selected pill. While `loading` the selected pill is already marked and the panel
 * shows a skeleton. Pills wrap onto more lines; there is no sideways scroll.
 */
export function PillTabs({
  label,
  tabs,
  selected,
  onSelect,
  loading = false,
  children,
}: {
  /** The accessible name of the tab list («Тип активу»). */
  label: string;
  tabs: readonly PillTab[];
  selected: string;
  onSelect: (id: string) => void;
  loading?: boolean;
  children: ReactNode;
}) {
  const base = useId();
  const list = useRef<HTMLDivElement | null>(null);
  const tabId = (id: string) => `${base}-tab-${id}`;
  const enabled = tabs.map((tab, i) => (tab.disabled ? -1 : i)).filter((i) => i >= 0);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const at = enabled.indexOf(index);
    const last = enabled.length - 1;
    const to =
      e.key === "ArrowRight"
        ? enabled[at === last ? 0 : at + 1]
        : e.key === "ArrowLeft"
          ? enabled[at <= 0 ? last : at - 1]
          : e.key === "Home"
            ? enabled[0]
            : e.key === "End"
              ? enabled[last]
              : undefined;
    if (to === undefined) return;
    e.preventDefault();
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to]?.focus();
    onSelect(tabs[to]!.id);
  };

  return (
    <>
      <div ref={list} className="ws-pill-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab, index) => {
          const isSelected = tab.id === selected;
          return (
            <button
              key={tab.id}
              id={tabId(tab.id)}
              type="button"
              role="tab"
              className="ws-pill-tab"
              aria-selected={isSelected}
              aria-controls={isSelected ? `${base}-panel` : undefined}
              aria-label={tab.count === undefined ? undefined : `${tab.label}, ${tab.count}`}
              disabled={tab.disabled}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              {tab.label}
              {tab.count === undefined ? null : <span className="ws-pill-count ws-tabular">{tab.count}</span>}
            </button>
          );
        })}
      </div>
      <div id={`${base}-panel`} role="tabpanel" aria-labelledby={tabId(selected)} className="ws-pill-panel">
        {loading ? <Skeleton variant="row" lines={3} /> : children}
      </div>
    </>
  );
}
