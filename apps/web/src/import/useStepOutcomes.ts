import { useEffect, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import { loadActiveAccounts, loadParse } from "./api.ts";
import { loadAccountRows, saveAccountDecisions } from "./accountsApi.ts";
import { decisionsOf, defaultChoice, proposedOf, savedChoice, rowId, type Choice } from "./accountsModel.ts";
import { toBeWritten } from "./questionsModel.ts";
import { useQuestionsStep } from "./useQuestionsStep.ts";

/**
 * IMP-08@main-flows AC 29: «Рахунки» is passed at once when the files hold one account and it is already in the space — the
 * row matches one open account (the card's mask) or is bound to one; its decision «Це мій наявний» is then saved here, as the
 * step itself would. Any other batch — several rows, a row to create, a row waiting for a confirmation, a read that failed —
 * leaves the step to the person. `enabled` waits until the files are parsed. For a file the new engine read, the step is
 * passed only on the server's sure offer or a bound account: a match by the previous account or the digits is shown there.
 */
export function useAccountsPassed(batchId: string | null, enabled: boolean): boolean {
  const api = useAuthApi();
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    if (!batchId || !enabled) return;
    let live = true;
    void (async () => {
      const [r, a] = await Promise.all([loadAccountRows(api, batchId), loadActiveAccounts(api)]);
      if (!live || !r.ok || !a.ok) return;
      const rows = r.data.accounts;
      const only = rows.length === 1 ? rows[0]! : null;
      if (!only || only.awaitsConfirmation) return setPassed(false);
      const ids = new Map<string, string>();
      for (const p of only.parts) ids.set(`${p.fileId}|${p.key ?? "own"}`, rowId(only));
      const saved = savedChoice(only, ids);
      let choice: Choice | null = saved;
      if (!choice) {
        choice = only.accountId
          ? { action: "existing", accountId: only.accountId }
          : defaultChoice(only, a.data);
      }
      if (choice.action !== "existing" || !choice.accountId) return setPassed(false);
      // ENG-08@engine FR 4: a guess of the screen is not saved over a file the new engine read.
      if (!saved && !only.accountId && !proposedOf(only, a.data)?.proposal.sure) {
        const p = await loadParse(api, batchId);
        if (!live) return;
        const engine = (fileId: string) =>
          !p.ok ||
          p.data.files.some(
            (f) => f.fileId === fileId && !!(f.checks as { engine?: unknown } | null)?.engine,
          );
        if (only.parts.some((part) => engine(part.fileId))) return setPassed(false);
      }
      if (!saved) {
        const out = await saveAccountDecisions(api, batchId, decisionsOf(only, choice, rows));
        if (!live || !out.ok) return setPassed(false);
      }
      setPassed(true);
    })();
    return () => {
      live = false;
      setPassed(false);
    };
  }, [api, batchId, enabled]);
  return enabled && passed;
}

/**
 * IMP-08@main-flows AC 6: whether «Перевірка» has no question (the wizard then skips it). Taken from the model the step
 * itself shows, so the two cannot drift. `false` while it is read and when a read fails: the step keeps «Далі». It is
 * `false` too while the server refuses the apply or no file is read: «Перевірка» then says why (FR 13).
 */
export function useReviewQuiet(batchId: string): {
  readonly quiet: boolean;
  /** IMP-08@main-flows FR 6: what «Застосувати» will add, while quiet and the server's count is known. */
  readonly add: ReturnType<typeof toBeWritten>;
} {
  const { view, questions } = useQuestionsStep(batchId, true);
  if (view.kind !== "ready" || view.compared.length === 0 || !view.readiness.ready || questions.length > 0)
    return { quiet: false, add: null };
  return { quiet: true, add: toBeWritten(view.files, view.data) };
}
