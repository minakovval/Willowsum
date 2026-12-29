import { type RefObject, useLayoutEffect, useState } from "react";

/** CMP-32 AC6: the panel is aligned to the button's end when it would leave the window at the right. */
export function useAlignEnd(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  buttonRef: RefObject<HTMLElement | null>,
): boolean {
  const [alignEnd, setAlignEnd] = useState(false);
  useLayoutEffect(() => {
    if (!open || !panelRef.current || !buttonRef.current) return;
    const at = buttonRef.current.getBoundingClientRect();
    const width = panelRef.current.getBoundingClientRect().width;
    const room = document.documentElement.clientWidth || window.innerWidth;
    setAlignEnd(at.left + width > room && at.right - width >= 0);
  }, [open, panelRef, buttonRef]);
  return alignEnd;
}
