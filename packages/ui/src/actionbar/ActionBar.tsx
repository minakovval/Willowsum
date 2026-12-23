import { useEffect, useRef, type ReactNode, type RefObject } from "react";

/** Under this window height (WCAG 1.4.10, strong zoom) the bar is not pinned; the CSS media query says the same. */
export const ACTION_BAR_MIN_WINDOW = 320;
/** A bar that ends closer than this to the bottom edge would stand under the toasts (two of them and their offset). */
const TOAST_ROOM = 200;
const HEIGHT_VAR = "--ws-action-bar-height";
const CLEARANCE_VAR = "--ws-action-bar-clearance";

const bars = new Set<HTMLElement>();
let resizes: ResizeObserver | undefined;

/**
 * Two numbers on the root, taken over every mounted bar (the largest, so two bars at once do not break it): the
 * height of a pinned bar (the page's bottom scroll padding) and how far above the bottom edge a toast has to stand.
 */
function measure() {
  const root = document.documentElement.style;
  let height = 0;
  let clearance = 0;
  for (const bar of bars) {
    const rect = bar.getBoundingClientRect();
    if (rect.height === 0 || rect.top >= window.innerHeight) continue;
    if (window.innerHeight >= ACTION_BAR_MIN_WINDOW) height = Math.max(height, rect.height);
    if (window.innerHeight - rect.bottom < TOAST_ROOM)
      clearance = Math.max(clearance, window.innerHeight - rect.top);
  }
  for (const [name, value] of [
    [HEIGHT_VAR, height],
    [CLEARANCE_VAR, clearance],
  ] as const) {
    if (value > 0) root.setProperty(name, `${Math.ceil(value)}px`);
    else root.removeProperty(name);
  }
}

/**
 * Registers a pinned action bar (class `ws-action-bar`) for the measurement above, until it unmounts. Without
 * `ResizeObserver` the numbers follow scrolling and window resizing only.
 */
export function useActionBar(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    if (bars.size === 0) {
      window.addEventListener("scroll", measure, { capture: true, passive: true });
      window.addEventListener("resize", measure);
      if (typeof ResizeObserver !== "undefined") {
        // The body too: content that grows above a short page moves the bar without any scrolling.
        resizes = new ResizeObserver(measure);
        resizes.observe(document.body);
      }
    }
    bars.add(bar);
    resizes?.observe(bar);
    measure();
    return () => {
      bars.delete(bar);
      resizes?.unobserve(bar);
      if (bars.size === 0) {
        window.removeEventListener("scroll", measure, { capture: true });
        window.removeEventListener("resize", measure);
        resizes?.disconnect();
        resizes = undefined;
      }
      measure();
    };
  }, [ref]);
}

/**
 * The action bar of a page with a form, a wizard step or a long list: pinned to the bottom edge of the window while the
 * content scrolls behind it, and at its own place in the flow after the last row. Page-level actions stay in the page
 * header; a dialog keeps its own foot (CMP-21).
 */
export function ActionBar({ children, className }: { children: ReactNode; className?: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  useActionBar(ref);
  return (
    <div ref={ref} className={className ? `ws-action-bar ${className}` : "ws-action-bar"}>
      {children}
    </div>
  );
}
