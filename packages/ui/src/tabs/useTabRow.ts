import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * CMP-11@ds FR 5 and FR 10 (and DS-13@ds FR 10): what a row of tabs needs after it is drawn. Both measure the selected
 * tab in the DOM (`aria-selected="true"`), so a label, a count or a font that changes the width is followed.
 */

/** Scrolls the row (never the page) so that the selected tab is inside it. */
function showSelected(list: HTMLElement, tab: HTMLElement) {
  const row = list.getBoundingClientRect();
  const own = tab.getBoundingClientRect();
  // The row's side padding is the room of the focus ring.
  const room = Number(getComputedStyle(list).paddingLeft.replace("px", "")) || 0;
  if (own.left < row.left + room) list.scrollLeft -= row.left + room - own.left;
  else if (own.right > row.right - room) list.scrollLeft += own.right - (row.right - room);
}

/**
 * Writes the selected tab's exact position and width to the row (`--ws-tab-x`, `--ws-tab-w`), which the underline of
 * design v2 is drawn from. Design v1 ignores them. `data-tab-moves` turns the transition on only after the selection
 * has changed once, so the first placement does not slide in from the edge.
 */
function placeUnderline(list: HTMLElement, tab: HTMLElement) {
  const row = list.getBoundingClientRect();
  const own = tab.getBoundingClientRect();
  list.style.setProperty("--ws-tab-x", `${own.left - row.left - list.clientLeft + list.scrollLeft}px`);
  list.style.setProperty("--ws-tab-w", `${own.width}px`);
}

/** Keeps the row of tabs in step with its selected tab: after every render and when a tab or the row changes size. */
export function useTabRow(
  list: RefObject<HTMLElement | null>,
  selected: string,
  { underline, tabs }: { underline: boolean; tabs: string },
) {
  const previous = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const row = list.current;
    const tab = row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!row || !tab) return;
    const changed = previous.current !== selected;
    if (underline) {
      if (changed && previous.current !== undefined) row.setAttribute("data-tab-moves", "");
      placeUnderline(row, tab);
    }
    // Only on a new selection: a render for another reason does not undo the user's own scrolling.
    if (changed) showSelected(row, tab);
    previous.current = selected;
  });

  useEffect(() => {
    const row = list.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const tab = row.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!tab) return;
      if (underline) placeUnderline(row, tab);
      showSelected(row, tab);
    });
    observer.observe(row);
    for (const tab of row.querySelectorAll('[role="tab"]')) observer.observe(tab);
    return () => observer.disconnect();
    // `tabs` names the tabs observed: a new set is observed again.
  }, [list, underline, tabs]);
}
