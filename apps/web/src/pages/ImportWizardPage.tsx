import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { FocusShell } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { rememberStep, saveDraftStep } from "../import/draft.ts";
import { AccountsStep } from "../import/AccountsStep.tsx";
import { CategoriesStep } from "../import/CategoriesStep.tsx";
import { FilesStep } from "../import/FilesStep.tsx";
import { RulesEditor } from "../importRules/RulesEditor.tsx";
import { ResultStep } from "../import/ResultStep.tsx";
import { QuestionsStep } from "../import/QuestionsStep.tsx";
import { type ImportStep, importPath, rulesOriginOf, TRANSACTIONS } from "../routing/routes.ts";
import { pageBeforeWizard } from "../routing/session.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { UnbuiltState } from "./SectionPage.tsx";
import { replaceRoute } from "../routing/origin.ts";

/**
 * The statement import wizard in focus mode (UX-09@PoC items 10, 14; IMP-08@PoC FR 1): no navigation; «×» goes
 * to the page the user came from (never one step back), or to «Гроші → Транзакції» when opened directly. Each step has its own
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
  const api = useAuthApi();
  const title = t("page.importWizard");
  useDocumentTitle(title);
  // IMP-08@main-flows FR 2: the step the user is on is the one «Продовжити імпорт» opens (kept on this device).
  useEffect(() => {
    if (!batchId) return;
    rememberStep(batchId, step);
    // AC22: the server keeps the step too, so another device opens the draft where it was left.
    // «Готово» is after the apply: the batch is no draft any more, so only the steps before it are kept.
    if (step !== "rules" && step !== "result") void saveDraftStep(api, batchId, step);
  }, [api, batchId, step]);
  // IMP-09@PoC FR 1: «Правила розбору» return to the step they were opened from (`?from=` of the address).
  const rulesOrigin = rulesOriginOf(window.location.hash);
  const leaveRules = () => window.location.assign(hrefFor(importPath(batchId!, rulesOrigin)));
  const leave = useCallback(() => {
    // IMP-08@main-flows FR 2: the page the wizard was opened from, not the previous step (#1727).
    replaceRoute(hrefFor(pageBeforeWizard() ?? TRANSACTIONS.path));
  }, []);
  // UX-09@PoC AC6 (owner decision 2026-12-01): the steps are saved on the server as they go, so «×» asks «Зберегти зміни?»
  // only while the current step holds unsaved local changes (the rule editor's recipe). «Зберегти» starts that step's own
  // save and the step leaves once it is saved, so the shell's close right after it is skipped.
  const [save, setSave] = useState<(() => void) | null>(null);
  const saving = useRef(false);
  const onUnsaved = useCallback((fn: (() => void) | null) => setSave(() => fn), []);
  const close = () => {
    if (saving.current) {
      saving.current = false;
      return;
    }
    leave();
  };
  // Only the rule editor holds unsaved changes, so the question names its rules (UX guide 20.1).
  const unsaved = save
    ? {
        subject: "parsingRules" as const,
        onSave: () => {
          saving.current = true;
          save();
        },
      }
    : undefined;
  return (
    <FocusShell title={title} closeLabel={t("shell.close")} onClose={close} unsaved={unsaved}>
      {step === "files" ? (
        <FilesStep batchId={batchId} onClose={leave} />
      ) : step === "accounts" && batchId ? (
        <AccountsStep batchId={batchId} />
      ) : step === "categories" && batchId ? (
        // IMP-08@main-flows FR 9–11 (G15): `/import/<batch>/categories`, only for a file with the user's category column.
        <CategoriesStep batchId={batchId} />
      ) : step === "rules" && batchId && fileId ? (
        // S-172 «Правила розбору» (IMP-09@PoC, row 141): `/import/<batch>/rules/<file>[/<template>]`, from «Виправити правила».
        <RulesEditor
          batchId={batchId}
          fileId={fileId}
          templateId={templateId ?? null}
          origin={rulesOrigin}
          onBack={leaveRules}
          onApplied={leaveRules}
          onUnsaved={onUnsaved}
          onLeave={leave}
        />
      ) : step === "review" && batchId ? (
        <QuestionsStep batchId={batchId} />
      ) : step === "result" && batchId ? (
        // «Результат» (row 138): `/import/<batch>/result`, where «Застосувати» of the review leads; it applies the batch.
        <ResultStep batchId={batchId} />
      ) : (
        <UnbuiltState icon="upload" />
      )}
    </FocusShell>
  );
}
