import { useCallback, useState } from "react";
import { useT } from "@willowsum/i18n";
import { type ToastTone } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { UNDO_KEYS, useUndoToastKeys } from "../toast/useUndoToastKeys.ts";
import { announceRestored, clearDeleted, restoreTransaction, useDeleted, useDeletedSeq } from "./deleted.ts";
import { AppToast } from "../toast/AppToast.tsx";

/**
 * DS-03@PoC AC10 (UI part; the server is #1091): «Транзакцію видалено» with the one action «Відмінити», which calls
 * `POST /v1/transactions/{id}/restore` and refreshes the list. One toast at a time; the result of «Відмінити» (or its
 * failure, «Помилка. …», which stays until closed) replaces it.
 *
 * Keyboard (#1134): Ctrl/Cmd+Z and F6, see `useUndoToastKeys`. The timer already stops while the focus is on the toast
 * (WCAG 2.2.1).
 */
export function DeletedToast() {
  const t = useT();
  const api = useAuthApi();
  const deleted = useDeleted();
  const seq = useDeletedSeq();
  const [shown, setNote] = useState<{ key: number; seq: number; text: string; tone: ToastTone } | null>(null);
  // A new delete replaces the answer of the previous «Відмінити».
  const note = shown && shown.seq === seq ? shown : null;

  const id = deleted?.id;
  const { actionRef, giveFocusBack } = useUndoToastKeys(id !== undefined);

  const undo = useCallback(
    (id: string) => {
      giveFocusBack();
      clearDeleted();
      const fail = () => setNote({ key: Date.now(), seq, text: t("tx.deleted.undoError"), tone: "error" });
      restoreTransaction(api, id)
        .then((o) => {
          if (!o.ok) return fail();
          setNote({ key: Date.now(), seq, text: t("tx.deleted.restored"), tone: "success" });
          announceRestored();
        })
        .catch(fail);
    },
    [api, giveFocusBack, seq, t],
  );

  if (deleted)
    return (
      <AppToast
        key={deleted.id + deleted.restorableUntil}
        text={t("tx.deleted.toast")}
        closeLabel={t("shell.close")}
        onDismiss={() => {
          giveFocusBack();
          clearDeleted();
        }}
        action={{ label: t("review.undo"), onAction: () => undo(deleted.id) }}
        actionRef={actionRef}
        actionKeys={UNDO_KEYS}
      />
    );
  if (note)
    return (
      <AppToast
        key={note.key}
        text={note.text}
        tone={note.tone}
        closeLabel={t("shell.close")}
        onDismiss={() => setNote(null)}
      />
    );
  return null;
}
