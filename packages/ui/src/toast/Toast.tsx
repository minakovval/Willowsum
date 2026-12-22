import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { designTokens } from "../tokens/design.ts";
import { designNear, useDesign } from "../theme/useDesign.ts";

/** «✓» success, «✕» error, «i» information (CMP-20 «Будова»). */
export type ToastTone = "success" | "error" | "info";

export interface ToastProps {
  /** One short line in the past tense («Категорію підтверджено»). */
  text: string;
  tone?: ToastTone | undefined;
  /** Design v2: the symbol of another action (a bin for a deletion) instead of the tone's marker (CMP-20@ds FR 2). */
  icon?: IconName | undefined;
  /** The one action, «Відмінити» (never «Скасувати»): returns the action just done; an error's «Повторити». */
  action?: { label: string; onAction: () => void } | undefined;
  /** Lets the consumer move the focus to the action (a shortcut that reaches the toast from anywhere). */
  actionRef?: Ref<HTMLButtonElement> | undefined;
  /** `aria-keyshortcuts` of the action, e.g. «Control+Z Meta+Z»: announced with the button. */
  actionKeys?: string | undefined;
  /** The accessible name of «×» («Закрити»). */
  closeLabel: string;
  /** «×», Esc inside the message, or the timer ran out; the consumer stops rendering it. */
  onDismiss: () => void;
}

const MARKER: Readonly<Record<ToastTone, IconName>> = { success: "check", error: "close", info: "info" };

/**
 * The toast of CMP-20 as the review queue needs it (BUD-12@PoC FR 6, wave 2 row 121): the result of the user's own
 * action, bottom left over the content (bottom centre in design v2), at most one action «Відмінити» and «×». A success or info message closes
 * itself after `duration-toast` (8 s; 5 s in design v2, CMP-20@ds FR 5), with the action after `duration-toast-undo` (10 s); an error stays until
 * closed. The timer stops while the pointer is over the message or the focus is inside it. `role="status"`: read
 * without moving the focus; it never takes the focus. One at a time: the consumer renders a single Toast and gives a
 * new message a new `key`, which replaces the previous one and starts its own timer. No countdown is shown.
 */
export function Toast({
  text,
  tone = "success",
  icon,
  action,
  actionRef,
  actionKeys,
  closeLabel,
  onDismiss,
}: ToastProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // The time left, read from the version's tokens when the timer first starts.
  const left = useRef<number | null>(null);
  const undo = action !== undefined;
  const hasAction = useRef(undo);
  const [design, designRef] = useDesign();
  const setRoot = useCallback(
    (el: HTMLDivElement | null) => {
      root.current = el;
      designRef(el);
    },
    [designRef],
  );
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);
  const paused = hovered || focused;

  useEffect(() => {
    if (tone === "error" || paused) return;
    const durations = designTokens(designNear(root.current!)).motion;
    left.current ??= durations[hasAction.current ? "duration-toast-undo" : "duration-toast"];
    const started = Date.now();
    const timer = window.setTimeout(() => dismiss.current(), left.current);
    return () => {
      window.clearTimeout(timer);
      left.current = Math.max(0, left.current! - (Date.now() - started));
    };
  }, [tone, paused]);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    dismiss.current();
  }, []);

  return (
    <div
      ref={setRoot}
      className="ws-toast"
      data-tone={tone}
      role="status"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={onKeyDown}
    >
      <span className="ws-toast-marker" aria-hidden="true">
        <Icon
          name={design === "v2" ? (icon ?? (tone === "error" ? "warning" : MARKER[tone])) : MARKER[tone]}
          size={16}
        />
      </span>
      <span className="ws-toast-text">{text}</span>
      {action ? (
        <button
          type="button"
          className="ws-toast-action"
          ref={actionRef}
          aria-keyshortcuts={actionKeys}
          onClick={action.onAction}
        >
          {action.label}
        </button>
      ) : null}
      <button type="button" className="ws-toast-close" aria-label={closeLabel} onClick={() => onDismiss()}>
        <Icon name="close" size={16} inButton />
      </button>
    </div>
  );
}
