import { useCallback, useEffect, useRef, type RefObject } from "react";
import { isReplacingUnfocused } from "./AppToast.tsx";

/** Shortcuts of «Відмінити» (CMP-20 «Клавіатура», DS-03@PoC AC10, WCAG 2.1.1): Ctrl/Cmd+Z undoes, F6 moves the focus to the toast. */
export const UNDO_KEYS = "Control+Z Meta+Z";
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
/** A modal owns the keyboard while it is open: Ctrl/Cmd+Z there is not an undo of the page behind it. */
const inDialog = (el: EventTarget | null) =>
  el instanceof Element && el.closest("[role=dialog], [role=alertdialog]") !== null;

export interface UndoToastKeys {
  /** Goes to `Toast`'s `actionRef`. */
  actionRef: RefObject<HTMLButtonElement | null>;
  /** Call it before the toast closes by Esc, «×» or «Відмінити»: gives the focus back to where F6 left it. */
  giveFocusBack: () => void;
}

/**
 * The keyboard path of an undo toast (#1134, #1273), one mechanism for every toast with «Відмінити»: while `active`
 * (the toast with the action is shown), Ctrl/Cmd+Z (outside a text field, outside a dialog, not on key repeat) presses
 * «Відмінити», and F6 moves the focus to the action; a second F6 inside the toast goes back to the browser. Esc, «×» or
 * «Відмінити» then give the focus back to where it was (or the page heading when that is gone). The toast is never a
 * focus trap: Tab leaves it like any other control.
 */
export function useUndoToastKeys(active: boolean): UndoToastKeys {
  const actionRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  /** Gives the focus back after the toast closes, if it was on the toast (or the page lost it). */
  const giveFocusBack = useCallback(() => {
    if (isReplacingUnfocused()) return;
    const active = document.activeElement;
    const inToast = active instanceof HTMLElement && active.closest(".ws-toast") !== null;
    const lost = active === null || active === document.body;
    const target = returnTo.current;
    returnTo.current = null;
    if (!inToast && !lost) return;
    if (target?.isConnected) return target.focus();
    const heading = document.querySelector<HTMLElement>("h1");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "F6" && !e.ctrlKey && !e.altKey && !e.metaKey && actionRef.current) {
        const focused = document.activeElement;
        // Already in the toast: the second F6 goes back to the browser (its own pane cycle).
        if (focused instanceof HTMLElement && focused.closest(".ws-toast")) return;
        e.preventDefault();
        if (focused instanceof HTMLElement) returnTo.current = focused;
        actionRef.current.focus();
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        !e.repeat &&
        e.key.toLowerCase() === "z" &&
        !typing(e.target) &&
        !inDialog(e.target)
      ) {
        e.preventDefault();
        actionRef.current?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  return { actionRef, giveFocusBack };
}
