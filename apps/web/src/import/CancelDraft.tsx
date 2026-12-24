import { useRef, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, ConfirmDialog } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { deleteBatch, loadBatch } from "./api.ts";
import { loadDraft } from "./draft.ts";
import "./import.css";

/** How the draft left the page: cancelled here, or already applied or deleted elsewhere (nothing was cancelled). */
export type DraftGone = "cancelled" | "applied" | "missing";

/**
 * IMP-01@main-flows FR 7: «Скасувати імпорт» on the draft banner. Only the confirmed press deletes the draft, with its
 * files and choices. A failed request re-reads the draft: while it is still there, the dialog keeps the error; once it
 * is gone (applied or deleted elsewhere), no success is claimed.
 */
export function CancelDraft({
  batchId,
  files,
  onGone,
}: {
  batchId: string;
  /** The draft's files, as the banner names them. */
  files: string;
  onGone: (how: DraftGone) => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Two presses before the next render send one request.
  const sending = useRef(false);
  // An earlier press got no clear answer: a later «not found» may be that press's own deletion.
  const unclear = useRef(false);
  const close = () => {
    setOpen(false);
    setFailed(false);
  };
  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const o = await deleteBatch(api, batchId);
    let how: DraftGone | null = "cancelled";
    if (!o.ok) {
      const now = await loadDraft(api);
      const code = o.kind === "problem" ? o.problem.code : undefined;
      if (!now.ok || now.data.draft?.batch.id === batchId) how = null;
      else if (code === "BATCH_STATE_CONFLICT") how = "applied";
      else if (code === "NOT_FOUND") how = unclear.current ? "cancelled" : "missing";
      else {
        // No clear answer, and the draft is gone: deleted by this press, or applied elsewhere. The batch tells which.
        const b = await loadBatch(api, batchId);
        if (b.ok) how = b.data.state === "applied" ? "applied" : "missing";
        else if (b.kind !== "problem" || b.problem.code !== "NOT_FOUND") how = null;
      }
      if (how === null && code !== "BATCH_STATE_CONFLICT" && code !== "NOT_FOUND") unclear.current = true;
    }
    sending.current = false;
    setBusy(false);
    if (how === null) {
      setFailed(true);
      return;
    }
    close();
    onGone(how);
  };
  return (
    <>
      <div className="imp-draft-cancel">
        <Button label={t("import.draft.cancel")} variant="quiet" size="sm" onClick={() => setOpen(true)} />
      </div>
      <ConfirmDialog
        open={open}
        onClose={close}
        title={t("import.draft.cancel.title")}
        text={t("import.draft.cancel.text", { files })}
        closeLabel={t("shell.close")}
        busy={busy}
        error={failed ? t("import.draft.cancel.failed") : undefined}
        cancelLabel={t("import.draft.cancel.keep")}
        confirmLabel={t("import.draft.cancel")}
        busyLabel={t("import.draft.cancel.busy")}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
