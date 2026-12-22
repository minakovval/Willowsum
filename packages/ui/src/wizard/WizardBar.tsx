import { useId } from "react";
import { useT } from "@willowsum/i18n";
import { ActionBar } from "../actionbar/ActionBar.tsx";
import { Button } from "../button/Button.tsx";

export interface WizardBarAction {
  label: string;
  onClick: () => void;
  disabled?: boolean | undefined;
  /** Why the action is not available: shown beside it, not hidden (SCR-02 «Недоступна дія не ховається»). */
  reason?: string | undefined;
  loading?: boolean | undefined;
}

export interface WizardBarProps {
  /** «Назад»: keeps the entered values; absent on the first step. */
  onBack?: (() => void) | undefined;
  /** What happens after this step (counts), already formatted by the caller. */
  status: string;
  /** The quiet action, when the step has one. */
  quiet?: Omit<WizardBarAction, "reason"> | undefined;
  /** The one primary action: the next step's name, or the finishing action on the last step. */
  primary: WizardBarAction;
}

/**
 * SCR-02 «Майстер»: the bottom bar of a wizard page — «Назад» on the left, then the status line (what happens
 * after this step), on the right at most two buttons: a quiet action if there is one and one primary action. The
 * status line is a polite live region. It stands in the shared pinned `ActionBar`.
 */
export function WizardBar({ onBack, status, quiet, primary }: WizardBarProps) {
  const t = useT();
  const reasonId = useId();
  return (
    <ActionBar>
      <div className="ws-wizard-bar" role="group" aria-label={t("wizard.bar")}>
        {onBack ? <Button label={t("wizard.back")} variant="secondary" onClick={onBack} /> : null}
        <p className="ws-wizard-bar-status" role="status">
          {status}
        </p>
        {primary.disabled && primary.reason ? (
          <p id={reasonId} className="ws-wizard-bar-reason">
            {primary.reason}
          </p>
        ) : null}
        <div className="ws-wizard-bar-actions">
          {quiet ? (
            <Button
              label={quiet.label}
              variant="quiet"
              onClick={quiet.onClick}
              disabled={quiet.disabled}
              loading={quiet.loading}
            />
          ) : null}
          <Button
            label={primary.label}
            variant="primary"
            onClick={primary.onClick}
            disabled={primary.disabled}
            loading={primary.loading}
            describedBy={primary.disabled && primary.reason ? reasonId : undefined}
          />
        </div>
      </div>
    </ActionBar>
  );
}
