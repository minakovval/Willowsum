import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Toast, type ToastProps } from "@willowsum/ui";

/**
 * CMP-20@ds FR 4 (guide 12.7): the one place a message of the app is drawn. Every source renders `AppToast` where it
 * used to render `Toast` (a guard test refuses `Toast` anywhere else); they all land in one stack on `<body>`, at most
 * one success or information message and one error. A new one calls `onDismiss` of the previous one of its kind, so
 * its owner drops it: its «Відмінити» goes and its action is final. An error stands under the success (the order is in
 * the stylesheet).
 */
type Kind = "error" | "other";

const shown = new Map<Kind, () => void>();

let keepFocus = false;
/** True while a message is being replaced and the focus is not on it: its owner must not move the focus (AC9). */
export const isReplacingUnfocused = (): boolean => keepFocus;

function replace(kind: Kind): void {
  const dismiss = shown.get(kind);
  if (!dismiss) return;
  shown.delete(kind);
  const held = document.activeElement?.closest<HTMLElement>(".ws-toast");
  keepFocus = !held || (held.dataset["tone"] === "error") !== (kind === "error");
  try {
    dismiss();
  } finally {
    keepFocus = false;
  }
}

let stack: HTMLElement | null = null;
function toastStack(): HTMLElement {
  if (!stack?.isConnected) {
    stack = document.createElement("div");
    stack.className = "ws-toast-stack";
    document.body.append(stack);
  }
  return stack;
}

export function AppToast(props: ToastProps) {
  const kind: Kind = props.tone === "error" ? "error" : "other";
  const [host] = useState(toastStack);
  const latest = useRef(props.onDismiss);
  useEffect(() => {
    latest.current = props.onDismiss;
  }, [props.onDismiss]);
  useLayoutEffect(() => {
    const dismiss = () => latest.current();
    replace(kind);
    shown.set(kind, dismiss);
    return () => {
      if (shown.get(kind) === dismiss) shown.delete(kind);
    };
  }, [kind]);
  return createPortal(<Toast {...props} />, host);
}
