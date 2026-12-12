import { useT } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";

/** DS-14@main-flows FR 1: `done` passed; `current`; `pending` not started; `error` «!» (a warning, not a money loss). */
export type StepMarkerState = "done" | "current" | "pending" | "error";

export interface StepMarkerProps {
  state: StepMarkerState;
  /** The number shown in `current` and `pending`, already formatted. */
  number?: string | undefined;
  /** 24 px (`page`, a wizard-page step) or 20 px (`dialog`, a dialog step and a decision-list row). */
  size?: "page" | "dialog";
  className?: string | undefined;
}

/**
 * DS-14@main-flows FR 1 «Маркер стану»: the circle shared by the step indicator (CMP-14) and the decision list. Passed —
 * `gain` with the «check» icon in `surface-200`; current — `brand` with the number in `on-brand`; not started —
 * `surface-300` with the number in `ink-muted`, no outline; error — «!» in `on-warning` on `tint-warning`. Decorative:
 * the state is spoken by the control that holds the marker.
 */
export function StepMarker({ state, number, size = "dialog", className }: StepMarkerProps) {
  const t = useT();
  const content =
    state === "done" ? (
      <Icon name="check" size={16} />
    ) : state === "error" ? (
      t("stepper.marker.error")
    ) : (
      number
    );
  return (
    <span
      className={["ws-step-marker", className].filter(Boolean).join(" ")}
      data-state={state}
      data-size={size}
      aria-hidden="true"
    >
      {content}
    </span>
  );
}
