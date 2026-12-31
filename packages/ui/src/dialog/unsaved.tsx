import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useT, type MessageKey, type Translate } from "@willowsum/i18n";
import { Dialog, type DialogAction } from "./Dialog.tsx";

/** What the question names as not saved; each has a whole sentence of its own in the catalogues. */
export type UnsavedSubject =
  | "changes"
  | "transaction"
  | "transfer"
  | "split"
  | "budget"
  | "budgetSettings"
  | "recurringPayment"
  | "profile"
  | "account"
  | "goal"
  | "expense"
  | "category"
  | "group"
  | "rule"
  | "parsingRules"
  | "bulk"
  | "balance"
  | "viewName"
  | "spaceName"
  | "description"
  | "merchant"
  | "categoryChange"
  | "appearance"
  | "type"
  | "groupOrder"
  | "contribution"
  | "note";

export interface UnsavedQuestion {
  subject: UnsavedSubject;
  /** The form is valid, so «Зберегти» can be offered; otherwise the question has no third button. */
  canSave: boolean;
  onKeep: () => void;
  onDiscard: () => void;
  onSave: () => void;
  /** «Зберегти» has to wait (a rate still loading). */
  saveDisabled?: boolean | undefined;
  busyLabel?: string | undefined;
}

/**
 * CMP-21@ds FR 6 (UX guide 9.7, 20.1): the one question asked before entered data is lost. Something can be saved:
 * «Зберегти зміни?» with three actions; nothing can: «Вийти без збереження?» with two, no inactive «Зберегти».
 */
export function unsavedQuestion(t: Translate, q: UnsavedQuestion) {
  const sentence = t(`dialog.unsaved.subject.${q.subject}` as MessageKey);
  const actions: DialogAction[] = [
    { label: t("dialog.form.unsaved.edit"), onClick: q.onKeep },
    // Beside the filled «Зберегти» the refusal stays calm (UX guide 7.1, 7.6); with two actions it is the danger one.
    {
      label: t("dialog.form.unsaved.discard"),
      variant: q.canSave ? "secondary" : "danger",
      onClick: q.onDiscard,
    },
  ];
  if (q.canSave)
    actions.push({
      label: t("dialog.form.unsaved.save"),
      variant: "primary",
      disabled: q.saveDisabled,
      busyLabel: q.busyLabel,
      onClick: q.onSave,
    });
  return {
    title: t(q.canSave ? "dialog.form.unsaved.title" : "dialog.form.unsaved.title.leave"),
    text: `${sentence} ${t(q.canSave ? "dialog.form.unsaved.text" : "dialog.form.unsaved.text.leave")}`,
    actions,
  };
}

/** The question as a dialog of its own, for a form that is a page (no dialog is open to turn into it). */
export function UnsavedDialog({
  open,
  busy,
  error,
  ...question
}: UnsavedQuestion & { open: boolean; busy?: boolean | undefined; error?: ReactNode }) {
  const t = useT();
  return (
    <Dialog
      open={open}
      onClose={question.onKeep}
      {...unsavedQuestion(t, question)}
      icon="edit"
      alert
      busy={busy}
      error={error}
    />
  );
}

/**
 * While `dirty`, closing or reloading the tab asks the browser's own question; registered only for that time. Returns
 * the removal, so it can be an effect's body.
 */
export function watchUnload(dirty: boolean): (() => void) | undefined {
  if (!dirty) return undefined;
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", ask);
  return () => window.removeEventListener("beforeunload", ask);
}

export function useBeforeUnload(dirty: boolean): void {
  useEffect(() => watchUnload(dirty), [dirty]);
}

/**
 * A dialog that turned into the question: focus goes to «Редагувати далі», and back to the form's first field after
 * it — never to <body> (CMP-21@ds FR 10). `ref` is any element inside the dialog that holds the form.
 */
export function useQuestionFocus(asking: boolean, ref: RefObject<HTMLElement | null>, field: string): void {
  const was = useRef(asking);
  useLayoutEffect(() => {
    if (was.current === asking) return;
    was.current = asking;
    const target = asking
      ? ref.current?.closest("dialog")?.querySelector<HTMLElement>(".ws-dialog-action")
      : ref.current?.querySelector<HTMLElement>(field);
    target?.focus();
  }, [asking, ref, field]);
}
