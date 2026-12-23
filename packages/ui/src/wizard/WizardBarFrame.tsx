import type { ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { ActionBar } from "../actionbar/ActionBar.tsx";

/**
 * SCR-02 «Майстер»: the frame of the bottom bar — the shared pinned `ActionBar` with the named group of the wizard's
 * actions. `WizardBar` fills it; a page whose actions it cannot describe (links, more than two buttons) passes its own:
 * `.ws-wizard-bar-status` and `.ws-wizard-bar-actions` lay them out.
 */
export function WizardBarFrame({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <ActionBar>
      <div className="ws-wizard-bar" role="group" aria-label={t("wizard.bar")}>
        {children}
      </div>
    </ActionBar>
  );
}
