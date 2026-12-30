import { useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Dialog, type DialogProps } from "./Dialog.tsx";
import { unsavedQuestion, useBeforeUnload, useQuestionFocus, type UnsavedQuestion } from "./unsaved.tsx";

/** What the question needs to know about the form in the dialog. */
export type Unsaved = Pick<
  UnsavedQuestion,
  "subject" | "canSave" | "onSave" | "saveDisabled" | "busyLabel"
> & {
  /** Something differs from what the dialog opened with: closing asks first. */
  dirty: boolean;
  /** The save was refused at a field, which the question hides: it says so and points back to the form. */
  failed?: boolean | undefined;
};

const FIELD = "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button";

/**
 * CMP-21@ds FR 6 for a short form in a `Dialog`: with unsaved changes «✕», Esc, the backdrop and «Скасувати» turn the
 * same dialog into the question, the fields hidden and kept; while there are changes the tab asks before it closes.
 * «Скасувати» is the action whose `onClick` is the very `onClose` given. Forms with steps or required fields use
 * `FormDialog`, which does this itself.
 */
export function GuardedDialog({ unsaved, ...dialog }: DialogProps & { unsaved: Unsaved }) {
  const { open, onClose, actions, children } = dialog;
  const t = useT();
  const content = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  // Closed, or nothing left to lose (saved, or typed back): no question next time (state adjusted during render).
  if (confirming && !(open && unsaved.dirty)) setConfirming(false);
  const asking = confirming && open && unsaved.dirty;
  useBeforeUnload(open && unsaved.dirty);
  useQuestionFocus(asking, content, FIELD);
  const requestClose = () => {
    if (unsaved.dirty) setConfirming(true);
    else onClose();
  };
  const keep = () => setConfirming(false);
  const question = asking
    ? {
        ...unsavedQuestion(t, { ...unsaved, onKeep: keep, onDiscard: onClose }),
        icon: "edit" as const,
        tone: "info" as const,
        alert: true,
        align: "start" as const,
        size: "default" as const,
        bar: "equal" as const,
        closeLabel: undefined,
        note: undefined,
        error: dialog.error ?? (unsaved.failed ? <p>{t("dialog.unsaved.saveError")}</p> : undefined),
      }
    : {
        actions: actions.map((a) => (a.onClick === onClose ? { ...a, onClick: requestClose } : a)),
      };
  return (
    <Dialog {...dialog} {...question} onClose={asking ? keep : requestClose}>
      {children ? (
        <div ref={content} className="ws-dialog-guarded" hidden={asking} inert={asking}>
          {children}
        </div>
      ) : null}
    </Dialog>
  );
}
