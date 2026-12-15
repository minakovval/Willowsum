import { useI18n } from "@willowsum/i18n";
import { AppLayout } from "../../pages/AppLayout.tsx";
import { BUDGET } from "../../routing/routes.ts";
import { useDocumentTitle } from "../../useDocumentTitle.ts";
import { BudgetShell } from "../BudgetShell.tsx";
import { TrendScreen } from "./TrendScreen.tsx";

/** BUD-16@PoC b), S-133 «Тренд» (PocPlanTrend): the head of «Бюджет» with the tabs (no breadcrumbs, UX-09@PoC item 3) and the screen. */
export function TrendPage() {
  const { t } = useI18n();
  useDocumentTitle(t("trend.title"));
  return (
    <AppLayout sectionId={BUDGET.sectionId} pageId={BUDGET.id}>
      <BudgetShell selected="trend">
        <TrendScreen />
      </BudgetShell>
    </AppLayout>
  );
}
