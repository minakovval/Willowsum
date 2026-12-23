import { formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { StepMarker, type StepMarkerState } from "./StepMarker.tsx";

/**
 * The state of one step (CMP-14@PoC «Стани», CMP-21@PoC «Індикатор кроків»): `current`; `done` — passed, opens
 * again; `available` — not opened yet but reachable; `unavailable` — an earlier step still has an empty or invalid
 * required field; `error` — a passed step whose required field became empty or invalid: «!» in `on-warning` on
 * `tint-warning` (DS-06 AC9; owner 2026-12-03: an input error is a warning, `loss` is for money).
 */
export type StepState = "current" | "done" | "available" | "unavailable" | "error";

export interface StepperStep {
  label: string;
  state: StepState;
  /** `new` on an `error` step: new subjects appeared after a return to an earlier step; the name says «є нове» (CMP-14@main-flows). */
  reason?: "new" | undefined;
  /** The step has nothing to choose for these data: it stays in the row and says so, visibly and in its name. */
  notNeeded?: boolean | undefined;
  /** A passed step after which the action is done (a bank connected, an import applied): shown passed, not pressable. */
  locked?: boolean | undefined;
}

export interface StepperProps {
  steps: readonly StepperStep[];
  /** The list's accessible name; by default «Кроки форми». */
  label?: string | undefined;
  /** A press (or Enter / Space) on a `done`, `available` or `error` step. */
  onSelect: (index: number) => void;
  /** `dialog` (default) under the title of a form dialog; `page` in the header of a wizard page (CMP-14@PoC). */
  size?: "dialog" | "page";
}

const NAME: Record<StepState, MessageKey> = {
  current: "stepper.step.current",
  done: "stepper.step.done",
  available: "stepper.step",
  unavailable: "stepper.step.unavailable",
  error: "stepper.step.error",
};

/**
 * The step indicator in the `dialog` size, under the title of a form split into steps (CMP-21@PoC «Форма
 * створення…», п. 7–8; card Stepper): a row of 44 px pills joined by 10 × 1 px dashes, each a 20 px circle with
 * the number or a marker («✓», «!») and the step's name. An `ol` with an accessible name; the current step has
 * `aria-current="step"`; passed, available and error steps are buttons; an unavailable step is not pressable and has
 * `aria-disabled="true"`. The state is in the marker and in the accessible name («Крок 2: Залишок — заповнено»), not
 * in colour alone. `size="page"` is the wizard-page header of CMP-14@PoC: 24 px circles, 14/20 names, 32 px dashes.
 */
export function Stepper({ steps, label, onSelect, size = "dialog" }: StepperProps) {
  const { t, locale } = useI18n();
  return (
    <ol className="ws-stepper" data-size={size} aria-label={label ?? t("stepper.form")}>
      {steps.map((step, i) => {
        const number = formatNumber(locale, String(i + 1));
        const name = t(
          step.state === "error" && step.reason === "new"
            ? "stepper.step.new"
            : step.notNeeded && step.state !== "current"
              ? "stepper.step.notNeeded"
              : NAME[step.state],
          {
            number,
            step: step.label,
          },
        );
        const markerState: StepMarkerState =
          step.state === "available" || step.state === "unavailable" ? "pending" : step.state;
        const body = (
          <>
            <StepMarker state={markerState} number={number} size={size} className="ws-stepper-mark" />
            <span className="ws-stepper-label" aria-hidden="true">
              {step.label}
              {step.notNeeded ? <span className="ws-stepper-note">{t("stepper.note.notNeeded")}</span> : null}
            </span>
            <span className="ws-visually-hidden">{name}</span>
          </>
        );
        const pressable =
          !step.locked && (step.state === "done" || step.state === "available" || step.state === "error");
        return (
          <li key={i} className="ws-stepper-item">
            {i > 0 ? <span className="ws-stepper-dash" aria-hidden="true" /> : null}
            {step.state === "current" ? (
              <span className="ws-stepper-step" data-state="current" aria-current="step">
                {body}
              </span>
            ) : (
              <button
                type="button"
                className="ws-stepper-step"
                data-state={step.state}
                aria-disabled={pressable ? undefined : "true"}
                tabIndex={pressable ? undefined : -1}
                onClick={() => {
                  if (pressable) onSelect(i);
                }}
              >
                {body}
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
