import { useT } from "@willowsum/i18n";
import { FocusShell } from "@willowsum/ui";
import { FilesStep } from "../import/FilesStep.tsx";
import { RulesEditor } from "../importRules/RulesEditor.tsx";
import { ResultStep } from "../import/ResultStep.tsx";
import { ReviewStep } from "../import/ReviewStep.tsx";
import { type ImportStep, importPath, TRANSACTIONS } from "../routing/routes.ts";
import { hasEarlierPage } from "../routing/session.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { EmptyState } from "./SectionPage.tsx";

/**
 * The statement import wizard in focus mode (UX-09@PoC items 10, 14; IMP-08@PoC FR 1): no navigation; «×» goes back
 * by history to the page the user came from, or to «Гроші → Транзакції» when opened directly. Each step has its own
 * address (`/import`, `/import/<batch>`, `/import/<batch>/review`, `/import/<batch>/result`). «Рахунок і файли» is
 * wave 2 row 136; «Перевірка розпізнавання» is row 137 (`ReviewStep`); «Результат» is row 138 (`ResultStep`).
 */
export function ImportWizardPage({
  batchId,
  step,
  fileId,
  templateId,
}: {
  batchId: string | null;
  step: ImportStep;
  fileId?: string | undefined;
  templateId?: string | undefined;
}) {
  const t = useT();
  const title = t("page.importWizard");
  useDocumentTitle(title);
  const close = () => {
    if (hasEarlierPage()) window.history.back();
    else window.location.replace(hrefFor(TRANSACTIONS.path));
  };
  return (
    <FocusShell title={title} closeLabel={t("shell.close")} onClose={close}>
      {step === "files" ? (
        <FilesStep batchId={batchId} onClose={close} />
      ) : step === "rules" && batchId && fileId ? (
        // S-172 «Правила розбору» (IMP-09@PoC, row 141): `/import/<batch>/rules/<file>[/<template>]`, from «Виправити правила».
        <RulesEditor
          batchId={batchId}
          fileId={fileId}
          templateId={templateId ?? null}
          onBack={() => window.location.assign(hrefFor(importPath(batchId, "review")))}
          onApplied={() => window.location.assign(hrefFor(importPath(batchId, "review")))}
        />
      ) : step === "review" && batchId ? (
        <ReviewStep batchId={batchId} />
      ) : step === "result" && batchId ? (
        // «Результат» (row 138): `/import/<batch>/result`, where «Застосувати» of the review leads; it applies the batch.
        <ResultStep batchId={batchId} />
      ) : (
        <EmptyState icon="upload" />
      )}
    </FocusShell>
  );
}
