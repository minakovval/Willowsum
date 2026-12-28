import type { ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, PageHeaderTemplate } from "@willowsum/ui";
import { BUDGET, childPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useBudgetTabs } from "./trend/tabs.ts";

export type BudgetTab = "budget" | "plan" | "compare" | "trend" | "flow";

/**
 * UX-09@PoC item 3 (П-4, №№ 15–17), BUD-02@PoC FR 17, CMP-11@PoC: the one head of the five tabs of «Бюджет» — the title
 * «Бюджет» with the button «Налаштування» on the right (owner, 2026-12-28: page settings are a named button, not «…»),
 * under it the tab row, always at the same place. No breadcrumbs: «Бюджет» is a page of the menu, not a nested one.
 * The control row of a tab goes below the tabs, inside its panel. The button opens «Налаштування бюджету»: the accounts
 * of the budget and «Видалити бюджет».
 */
export function BudgetShell({
  selected,
  settings = true,
  children,
}: {
  selected: BudgetTab;
  /** There is nothing to configure without a budget (the page shows its empty state): no button. */
  settings?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const { label, tabs } = useBudgetTabs();
  return (
    <PageHeaderTemplate
      title={t(BUDGET.label)}
      actions={
        settings ? (
          <Button
            label={t("planning.budget.settings.open")}
            icon="settings"
            href={hrefFor(childPath("budgetAccounts"))}
          />
        ) : undefined
      }
      tabs={{ label, items: tabs, selected, panelId: "budget-panel" }}
    >
      {children}
    </PageHeaderTemplate>
  );
}
