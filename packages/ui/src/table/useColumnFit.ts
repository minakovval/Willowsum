import { useLayoutEffect, useRef, type RefObject } from "react";
import { layout } from "../tokens/index.ts";

/**
 * CMP-26@PoC «Адаптивність»: the table turns into cards when its own columns do not fit, not only below 520 px of
 * the container. «Fit» means that no word of a heading or a cell breaks in the middle, no amount is cut, and a cut
 * text, badge or control keeps at least this much of itself (px).
 */
const TEXT_MIN = 96;
/** A long name or description is cut anyway (its full text is in the tooltip), so it may keep less. */
const LONG_TEXT = 160;
const LONG_TEXT_MIN = 64;
const BADGE_MIN = 160;
/** Sub-pixel noise of the browser's layout. */
const SLACK = 1;

/** The inner width of a cell: what its content can take. */
function room(cell: HTMLElement): number {
  const s = getComputedStyle(cell);
  // Computed lengths are «16px»: the unit goes, the number stays (no money here).
  const px = (v: string) => Number(v.replace("px", "")) || 0;
  return cell.clientWidth - px(s.paddingLeft) - px(s.paddingRight);
}

/** A word of the cell that stands on two lines though the whole container could hold it. */
function breaksAWord(cell: HTMLElement, limit: number): boolean {
  const range = document.createRange();
  if (typeof range.getClientRects !== "function") return false;
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(".ws-visually-hidden")) continue;
    for (const m of (node.textContent ?? "").matchAll(/[^\s\-‐–—/]+/g)) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const rects = [...range.getClientRects()];
      const first = rects[0];
      if (!first || !rects.some((r) => Math.abs(r.top - first.top) > SLACK * 2)) continue;
      if (rects.reduce((sum, r) => sum + r.width, 0) <= limit) return true;
    }
  }
  return false;
}

/** Something in the cell is cut shorter than it may be. */
function cuts(cell: HTMLElement): boolean {
  // An amount that sizes itself (AmountFit abbreviates it) is never cut, whatever its hidden measure needs.
  if (cell.querySelector(".ws-amount-fit")) return false;
  const amount = cell.classList.contains("ws-dtable-end");
  const wide = cell.classList.contains("ws-dtable-badge") || cell.classList.contains("ws-dtable-decision");
  for (const el of [cell, ...cell.querySelectorAll<HTMLElement>("*")]) {
    if (el.scrollWidth <= el.clientWidth + SLACK || el.clientWidth <= SLACK) continue;
    if (el.closest(".ws-visually-hidden")) continue;
    // An amount and a heading are never cut; a cell that lets its content out cuts it at the next one.
    if (amount || el === cell) return true;
    if (getComputedStyle(el).overflowX === "visible") continue;
    const text = el.scrollWidth > LONG_TEXT ? LONG_TEXT_MIN : Math.min(el.scrollWidth, TEXT_MIN);
    if (el.clientWidth + SLACK < (wide ? Math.min(el.scrollWidth, BADGE_MIN) : text)) return true;
  }
  return false;
}

function fits(table: HTMLTableElement, width: number): boolean {
  for (const cell of table.querySelectorAll<HTMLTableCellElement>("th, td:not([colspan])")) {
    if (cell.classList.contains("ws-dtable-select")) continue;
    if (cuts(cell)) return false;
    // The widest word that could stand in one line of a card or a column of its own.
    if (breaksAWord(cell, width - (cell.clientWidth - room(cell)))) return false;
  }
  return true;
}

/** Sets `data-cards` on the frame: measured in the table form, before the browser paints, after every render. */
function decide(wrap: HTMLElement) {
  const frame = wrap.querySelector<HTMLElement>(":scope > .ws-dtable-frame");
  const width = wrap.clientWidth;
  // Below the threshold the stylesheet already draws cards.
  if (!frame || width < layout["table-stack-below"]) {
    frame?.removeAttribute("data-cards");
    return;
  }
  const table = frame.querySelector<HTMLTableElement>(":scope > table.ws-dtable");
  if (!table) return;
  // The height is held while the table form is measured, so the page never shortens under the reader.
  const held = wrap.style.minHeight;
  wrap.style.minHeight = `${wrap.offsetHeight}px`;
  frame.removeAttribute("data-cards");
  if (!fits(table, width)) frame.setAttribute("data-cards", "true");
  wrap.style.minHeight = held;
}

export function useColumnFit(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  const seen = useRef(0);
  useLayoutEffect(() => {
    if (enabled && ref.current) decide(ref.current);
  });
  useLayoutEffect(() => {
    const wrap = ref.current;
    if (!enabled || !wrap) return;
    const again = () => decide(wrap);
    // Web fonts change the width of every word.
    void document.fonts?.ready.then(again);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // Cards change the height; only a new width asks again.
      if (wrap.clientWidth === seen.current) return;
      seen.current = wrap.clientWidth;
      again();
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [ref, enabled]);
}
