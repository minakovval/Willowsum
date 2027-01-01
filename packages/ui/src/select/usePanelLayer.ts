import { useLayoutEffect, type RefObject } from "react";

export interface PanelLayerOptions {
  /**
   * The horizontal place against the field: `field` — exactly as wide (CMP-03); `content` — at least as wide, from its
   * start (the list button); `start` / `end` — the panel keeps its own width at that edge (the currency list).
   */
  fit: "field" | "content" | "start" | "end";
  /** The field the panel belongs to; default — the element around the panel. */
  anchor?: (panel: HTMLElement) => Element | null;
  /** Outside a dialog too: a panel this answers `true` for becomes a layer (a row menu in a card that clips it). */
  clipped?: (panel: HTMLElement) => boolean;
}

/**
 * CMP-03@PoC: inside a `<dialog>` the open list is a layer over the dialog, not cut by its scrolling body. The panel
 * stays where it is in the DOM (outside press, focus trap and Esc work as before) and turns `position: fixed`: under
 * the field, or above it when there is not enough room below and more above; its height is limited to that room. It is
 * placed before paint, so a later effect may give it the focus, and again on window resize, on a scroll of anything
 * but the panel itself and when the dialog changes its size. A box that cuts the list in the same way without being a
 * `<dialog>` (a scrolled table, a dialog of the app's own) asks for it with `data-panel-layer`. Elsewhere nothing is
 * touched, unless `clipped` says that an ancestor would cut the panel.
 */
export function usePanelLayer(
  open: boolean,
  panel: RefObject<HTMLElement | null>,
  { fit, anchor, clipped }: PanelLayerOptions,
): void {
  useLayoutEffect(() => {
    const el = panel.current;
    const dialog = el?.closest("dialog, [data-panel-layer]");
    if (!open || !el || !(dialog || el.hasAttribute("data-layer") || clipped?.(el))) return;
    const field = () => (anchor ? anchor(el) : el.parentElement);
    el.setAttribute("data-layer", "");
    // The room is `--ws-panel-room`; a height the panel got for its place in the flow no longer holds.
    el.style.removeProperty("max-block-size");
    let above: boolean | null = null;
    const place = () => {
      const box = field();
      if (!box) return;
      const r = box.getBoundingClientRect();
      const style = el.style;
      if (fit === "field") style.setProperty("width", `${r.width}px`);
      if (fit === "content") style.setProperty("min-width", `${r.width}px`);
      const gap = Number(getComputedStyle(el).marginTop.replace(/px$/, "")) || 0;
      const below = window.innerHeight - r.bottom - 2 * gap;
      const over = r.top - 2 * gap;
      if (above === null) {
        // The height the panel would take with room enough (its own maximum still applies).
        style.removeProperty("--ws-panel-room");
        const natural = el.offsetHeight;
        above = natural > below && over > below;
      }
      style.setProperty("--ws-panel-room", `${Math.max(0, above ? over : below)}px`);
      style.setProperty("top", above ? "auto" : `${r.bottom}px`);
      style.setProperty("bottom", above ? `${window.innerHeight - r.top}px` : "auto");
      const left = fit === "end" ? r.right - el.offsetWidth : r.left;
      style.setProperty("left", `${Math.max(0, Math.min(left, window.innerWidth - el.offsetWidth))}px`);
      style.setProperty("right", "auto");
    };
    place();
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place();
    };
    const onResize = () => {
      const top = el.querySelector<HTMLElement>('[role="listbox"]') ?? el;
      const scrolled = top.scrollTop;
      above = null;
      place();
      top.scrollTop = scrolled;
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    // The dialog is centred: content that arrives while the list is open moves the field.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place());
    observer?.observe(dialog ?? document.body);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();
    };
  }, [open, panel, fit, anchor, clipped]);
}
