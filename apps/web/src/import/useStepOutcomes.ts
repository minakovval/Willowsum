import { useEffect, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import { loadActiveAccounts, loadBatch } from "./api.ts";
import { loadAccountRows, saveAccountDecisions } from "./accountsApi.ts";
import { decisionsOf, defaultChoice, savedChoice, rowId, type Choice } from "./accountsModel.ts";
import { loadReview } from "./reviewApi.ts";
import { questionCount } from "./reviewModel.ts";

/**
 * IMP-08@main-flows AC 29: «Рахунки» is passed at once when the files hold one account and it is already in the space — the
 * row matches one open account (the card's mask) or is bound to one; its decision «Це мій наявний» is then saved here, as the
 * step itself would. Any other batch — several rows, a row to create, a row waiting for a confirmation, a read that failed —
 * leaves the step to the person. `enabled` waits until the files are parsed.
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
 * IMP-08@main-flows AC 6: whether no file of the batch has a row with a question («Перевірка» is then without questions and
 * the wizard skips it). `false` while it is read and when a read fails: the step keeps «Далі».
 */
export function useReviewQuiet(batchId: string): boolean {
  const api = useAuthApi();
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const b = await loadBatch(api, batchId);
      if (!live || !b.ok) return;
      const ids = b.data.fileList.filter((f) => f.status === "accepted").map((f) => f.id);
      const reviews = await Promise.all(ids.map((id) => loadReview(api, batchId, id)));
      if (live) setQuiet(reviews.length > 0 && reviews.every((x) => x.ok && questionCount(x.data) === 0));
    })();
    return () => {
      live = false;
    };
  }, [api, batchId]);
  return quiet;
}
