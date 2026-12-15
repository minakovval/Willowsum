import { useI18n } from "@willowsum/i18n";
import { AppLayout } from "../../pages/AppLayout.tsx";
import { BUDGET } from "../../routing/routes.ts";
import { useDocumentTitle } from "../../useDocumentTitle.ts";
import { BudgetShell } from "../BudgetShell.tsx";
import { FlowScreen } from "./FlowScreen.tsx";

/** BUD-08@PoC b), S-134 «Грошовий потік» (PocPlanFlow): the head of «Бюджет» with the tabs (no breadcrumbs, UX-09@PoC item 3) and the screen. */
export function FlowPage() {
  const { t } = useI18n();
  useDocumentTitle(t("flow.title"));
  return (
    <AppLayout sectionId={BUDGET.sectionId} pageId={BUDGET.id}>
      <BudgetShell selected="flow">
        <FlowScreen />
      </BudgetShell>
    </AppLayout>
  );
}
