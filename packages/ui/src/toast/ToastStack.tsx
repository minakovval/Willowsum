import { Toast, type ToastProps } from "./Toast.tsx";

export interface ToastEntry extends ToastProps {
  /** A new message gets a new id: it replaces the shown one of its kind and starts its own timer. */
  id: string;
}

export interface ToastStackProps {
  /** Messages in the order they were raised; the stack keeps the newest error and the newest success or info. */
  toasts: readonly ToastEntry[];
}

/**
 * The placement and the queue rule of CMP-20@PoC: bottom left (bottom centre in design v2), at most two messages at once, one error and one
 * success or information. A new success or information message replaces the previous one of its kind (its «Відмінити»
 * goes with it, the action is final) and sits above an unclosed error without pushing it out; a new error replaces the
 * previous error. There is no queue. The consumer drops an entry from `toasts` in its `onDismiss`.
 */
export function ToastStack({ toasts }: ToastStackProps) {
  const error = [...toasts].reverse().find((t) => t.tone === "error");
  const other = [...toasts].reverse().find((t) => t.tone !== "error");
  const shown = [other, error].filter((t): t is ToastEntry => t !== undefined);
  if (shown.length === 0) return null;
  return (
    <div className="ws-toast-stack">
      {shown.map(({ id, ...props }) => (
        <Toast key={id} {...props} />
      ))}
    </div>
  );
}
