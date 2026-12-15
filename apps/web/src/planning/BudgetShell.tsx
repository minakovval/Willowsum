import { useState, type ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { ConfirmDialog, PageHeaderTemplate, type MenuItem } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { BUDGET, childPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useBudgetTabs } from "./trend/tabs.ts";

export type BudgetTab = "budget" | "plan" | "compare" | "trend" | "flow";

/**
 * UX-09@PoC item 3 (П-4, №№ 15–17), BUD-02@PoC FR 17, CMP-11@PoC: the one head of the five tabs of «Бюджет» — the title
 * «Бюджет» with «…» on the right (№ 2: it takes the place of the gear), under it the tab row, always at the same place.
 * No breadcrumbs: «Бюджет» is a page of the menu, not a nested one. The control row of a tab goes below the tabs, inside
 * its panel. «Видалити бюджет…» asks for a confirmation over the page; «Рахунки в бюджеті…» opens the accounts page.
 */
export function BudgetShell({
  selected,
  menu = true,
  onDeleted,
  children,
}: {
  selected: BudgetTab;
  /** There is nothing to configure or delete without a budget (the page shows its empty state): no «…». */
  menu?: boolean;
  /** The page that shows the budget reads it again after the budget is deleted. */
  onDeleted?: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const { label, tabs } = useBudgetTabs();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const remove = async () => {
    setBusy(true);
    setFailed(false);
    const o = await outcome(api.DELETE("/v1/budget"));
    setBusy(false);
    if (o.ok) {
      setAsking(false);
      window.location.hash = BUDGET.path;
      onDeleted?.();
    } else setFailed(true);
  };

  const more: MenuItem[] = menu
    ? [
        {
          id: "accounts",
          label: t("planning.budget.menu.accounts"),
          icon: "accounts",
          href: hrefFor(childPath("budgetAccounts")),
        },
        {
          id: "delete",
          label: t("planning.budget.menu.delete"),
          icon: "trash",
          danger: true,
          onSelect: () => {
            setFailed(false);
            setAsking(true);
          },
        },
      ]
    : [];

  return (
    <>
      <PageHeaderTemplate
        title={t(BUDGET.label)}
        more={more}
        tabs={{ label, items: tabs, selected, panelId: "budget-panel" }}
      >
        {children}
      </PageHeaderTemplate>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title={t("planning.budget.settings.delete")}
        text={t("planning.budget.settings.delete.text")}
        closeLabel={t("shell.close")}
        cancelLabel={t("dialog.form.cancel")}
        confirmLabel={t("planning.budget.settings.delete")}
        busyLabel={t("planning.budget.settings.deleting")}
        busy={busy}
        error={failed ? t("planning.budget.settings.delete.error") : undefined}
        onConfirm={() => void remove()}
      />
    </>
  );
}
