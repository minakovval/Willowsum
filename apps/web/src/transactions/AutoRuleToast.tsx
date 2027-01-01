import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { useAuthApi } from "../auth/api.ts";
import { AppToast } from "../toast/AppToast.tsx";
import { UNDO_KEYS, useUndoToastKeys } from "../toast/useUndoToastKeys.ts";
import {
  announceAutoRule,
  autoRuleText,
  undoAutoRule,
  useAutoRuleNotice,
  type AutoRuleNotice,
} from "./autoRule.ts";

/** BUD-14@poc FR 20, AC31: «Створено правило: …» of the transaction details, with «Відмінити» of the rule alone. */
export function AutoRuleToast() {
  const shown = useAutoRuleNotice();
  return shown ? <Shown key={shown.serial} notice={shown.notice} /> : null;
}

function Shown({ notice }: { notice: AutoRuleNotice }) {
  const t = useT();
  const api = useAuthApi();
  const [state, setState] = useState<"shown" | "busy" | "undone" | "failed">("shown");
  const canUndo = notice.kind === "made" && state === "shown";
  const { actionRef, giveFocusBack } = useUndoToastKeys(canUndo);

  const undo = () => {
    if (notice.kind !== "made") return;
    giveFocusBack();
    setState("busy");
    void undoAutoRule(api, notice.rule).then((ok) => setState(ok ? "undone" : "failed"));
  };
  const text =
    notice.kind === "limit"
      ? t("autoRule.limit")
      : state === "undone"
        ? t(notice.rule.result === "created" ? "autoRule.undone" : "autoRule.undoneChange")
        : state === "failed"
          ? t("autoRule.undoFailed")
          : autoRuleText(t, notice.rule, notice.category);
  return (
    <AppToast
      // A new message is announced afresh: the outcome of «Відмінити» replaces the first one.
      key={state === "busy" ? "shown" : state}
      text={text}
      tone={state === "failed" ? "error" : "success"}
      closeLabel={t("shell.close")}
      onDismiss={() => {
        giveFocusBack();
        announceAutoRule(null);
      }}
      actionRef={actionRef}
      actionKeys={canUndo ? UNDO_KEYS : undefined}
      action={canUndo ? { label: t("review.undo"), onAction: undo } : undefined}
    />
  );
}
