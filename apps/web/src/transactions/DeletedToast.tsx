import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Toast, type ToastTone } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { clearDeleted, restoreTransaction, useDeleted, useDeletedSeq } from "./deleted.ts";

/** Shortcuts of «Відмінити» (DS-03@PoC AC10, WCAG 2.1.1): Ctrl/Cmd+Z undoes, F6 moves the focus to the toast. */
const UNDO_KEYS = "Control+Z Meta+Z";
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
/** A modal owns the keyboard while it is open: Ctrl/Cmd+Z there is not an undo of the page behind it. */
const inDialog = (el: EventTarget | null) =>
  el instanceof Element && el.closest("[role=dialog], [role=alertdialog]") !== null;

/**
 * DS-03@PoC AC10 (UI part; the server is #1091): «Транзакцію видалено» with the one action «Відмінити», which calls
 * `POST /v1/transactions/{id}/restore` and refreshes the list. One toast at a time; the result of «Відмінити» (or its
 * failure, «Помилка. …», which stays until closed) replaces it.
 *
 * Keyboard (#1134): the toast comes after the whole page in the tab order, so while it is shown Ctrl/Cmd+Z (outside a
 * text field, outside a dialog, not on key repeat) presses «Відмінити», and F6 moves the focus to it; Esc, «×» or «Відмінити» then give the focus back to
 * where it was (or the page heading when that is gone). The timer already stops while the focus is on the toast
 * (WCAG 2.2.1); the toast is never a focus trap: Tab leaves it like any other control.
 */
export function DeletedToast({ onRestored }: { onRestored: () => void }) {
  const t = useT();
  const api = useAuthApi();
  const deleted = useDeleted();
  const seq = useDeletedSeq();
  const [shown, setNote] = useState<{ key: number; seq: number; text: string; tone: ToastTone } | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  // A new delete replaces the answer of the previous «Відмінити».
  const note = shown && shown.seq === seq ? shown : null;

  /** Gives the focus back after the toast closes, if it was on the toast (or the page lost it). */
  const giveFocusBack = useCallback(() => {
    const active = document.activeElement;
    const inToast = active instanceof HTMLElement && active.closest(".ws-toast") !== null;
    const lost = active === null || active === document.body;
    const target = returnTo.current;
    returnTo.current = null;
    if (!inToast && !lost) return;
    if (target?.isConnected) return target.focus();
    const heading = document.querySelector<HTMLElement>("h1");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, []);

  const undo = useCallback(
    (id: string) => {
      giveFocusBack();
      clearDeleted();
      const fail = () => setNote({ key: Date.now(), seq, text: t("tx.deleted.undoError"), tone: "error" });
      restoreTransaction(api, id)
        .then((o) => {
          if (!o.ok) return fail();
          setNote({ key: Date.now(), seq, text: t("tx.deleted.restored"), tone: "success" });
          onRestored();
        })
        .catch(fail);
    },
    [api, giveFocusBack, onRestored, seq, t],
  );

  const id = deleted?.id;
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "F6" && !e.ctrlKey && !e.altKey && !e.metaKey && actionRef.current) {
        const active = document.activeElement;
        // Already in the toast: the second F6 goes back to the browser (its own pane cycle).
        if (active instanceof HTMLElement && active.closest(".ws-toast")) return;
        e.preventDefault();
        if (active instanceof HTMLElement) returnTo.current = active;
        actionRef.current.focus();
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        !e.repeat &&
        e.key.toLowerCase() === "z" &&
        !typing(e.target) &&
        !inDialog(e.target)
      ) {
        e.preventDefault();
        undo(id);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [id, undo]);

  if (deleted)
    return (
      <Toast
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
      <Toast
        key={note.key}
        text={note.text}
        tone={note.tone}
        closeLabel={t("shell.close")}
        onDismiss={() => setNote(null)}
      />
    );
  return null;
}
