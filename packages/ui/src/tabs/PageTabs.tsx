import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { useTabRow } from "./useTabRow.ts";

export interface PageTab {
  id: string;
  label: string;
  href: string;
  /** CMP-11@ds FR 6: the tab does nothing: no address, `aria-disabled`, skipped by the arrows. */
  disabled?: boolean | undefined;
  /** Why the tab is disabled: its tooltip (colour is not the only sign). */
  disabledReason?: string | undefined;
}

/**
 * The «Вкладки сторінки» variant of CMP-11 (v1: pills under the page heading; design v2: underline tabs) for sub-pages that
 * have their own address: each tab is a link, so the address and the history follow the tab. `role="tablist"` and
 * `role="tab"` with `aria-selected`; ← → move to the neighbouring tab and open it, Home and End the first and the
 * last; only the selected tab is in the Tab order, and the panel follows it.
 */
export function PageTabs({
  label,
  tabs,
  selected,
  panelId,
  children,
}: {
  /** The accessible name of the tab list («Борги»). */
  label: string;
  tabs: readonly PageTab[];
  selected: string;
  /** The id of the panel (`role="tabpanel"`), named by the selected tab. */
  panelId: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  const tabId = (id: string) => `${panelId}-tab-${id}`;
  useTabRow(list, selected, { underline: true, tabs: tabs.map((tab) => tab.id).join() });

  const onKeyDown = (e: KeyboardEvent<HTMLAnchorElement>, index: number) => {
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
    const target = list.current?.querySelectorAll<HTMLAnchorElement>('[role="tab"]')[next];
    target?.focus();
    window.location.assign(tabs[next]!.href);
  };

  // UX-09@PoC EC 1: a page with one sub-page has no tabs.
  if (tabs.length < 2) return <>{children}</>;

  return (
    <>
      <div ref={list} className="ws-page-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab, index) => {
          const isSelected = tab.id === selected;
          return (
            <a
              key={tab.id}
              id={tabId(tab.id)}
              role="tab"
              className="ws-page-tab"
              href={tab.disabled ? undefined : tab.href}
              aria-disabled={tab.disabled || undefined}
              title={tab.disabled ? tab.disabledReason : undefined}
              aria-selected={isSelected}
              aria-controls={isSelected ? panelId : undefined}
              tabIndex={isSelected ? 0 : -1}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              {/* The span lifts the label over the disabled ground; other tabs keep their text in the link itself. */}
              {tab.disabled ? <span className="ws-page-tab__label">{tab.label}</span> : tab.label}
            </a>
          );
        })}
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(selected)} className="ws-page-tabpanel">
        {children}
      </div>
    </>
  );
}
