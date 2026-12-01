import { useEffect, useState, type ReactNode } from "react";
import { useI18n, type Translate } from "@willowsum/i18n";
import { Button, Dialog } from "@willowsum/ui";
import type { RollbackMode } from "./resultApi.ts";
import { useRollbackCounts, type CountsView } from "./useResultStep.ts";
import type { Failure } from "./useReviewStep.ts";

/** The text an API failure is shown with: its own code (and the support id), as «Код: …». */
export const codeOf = (f: Failure): string | undefined => f.supportId ?? (f.code ? f.code : undefined);

/**
 * The rollback dialog of a batch (IMP-04@PoC FR 8, IMP-16@PoC FR 4), shared by the step «Результат» (S-174) and the tab
 * «Історія» (S-163): the counts are read from `GET …/rollback` each time it opens, «Залишити змінені вручну» is on by
 * default, «Відкотити» waits for the counts and is busy while the request runs; the dialog stays open on a failure.
 */
export function RollbackDialog(props: {
  batchId: string;
  open: boolean;
  rolling: boolean;
  failure: Failure | null;
  onClose: () => void;
  onRollback: (mode: RollbackMode) => Promise<boolean>;
}) {
  // Mounted only while open: each opening starts with the box on and reads the counts again.
  return props.open ? <OpenRollbackDialog {...props} /> : null;
}

function OpenRollbackDialog({
  batchId,
  open,
  rolling,
  failure,
  onClose,
  onRollback,
}: {
  batchId: string;
  open: boolean;
  rolling: boolean;
  failure: Failure | null;
  onClose: () => void;
  onRollback: (mode: RollbackMode) => Promise<boolean>;
}) {
  const { t } = useI18n();
  // IMP-04@PoC FR 8, IMP-16@PoC FR 4 (owner, 2026-11-26): the box is on by default; off rolls back every transaction.
  const [keepManual, setKeepManual] = useState(true);
  const counts = useRollbackCounts(batchId);
  const { load } = counts;
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Dialog
      open={open}
      onClose={() => (rolling ? undefined : onClose())}
      title={t("importResult.rollback.dialog.title")}
      text={t("importResult.rollback.dialog.text")}
      icon="warning"
      tone="warning"
      align="start"
      closeLabel={t("shell.close")}
      busy={rolling}
      error={failure ? rollbackError(t, failure) : undefined}
      actions={[
        { label: t("importResult.rollback.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("importResult.rollback.confirm"),
          busyLabel: t("importResult.rollback.busy"),
          variant: "danger",
          disabled: counts.view.kind !== "ready",
          onClick: () => {
            void onRollback(keepManual ? "keep-changed" : "all").then((done) => {
              if (done) onClose();
            });
          },
        },
      ]}
    >
      <label className="imp-result-keep">
        <input type="checkbox" checked={keepManual} onChange={(e) => setKeepManual(e.target.checked)} />
        <span>{t("importResult.rollback.keepManual")}</span>
      </label>
      <RollbackCountsNote view={counts.view} keepManual={keepManual} onRetry={load} />
    </Dialog>
  );
}

/** «Буде відкочено транзакцій: N. Змінених вручну, що збережуться: M.» (IMP-16 FR 4): the API's whole numbers, shown as they are. */
function RollbackCountsNote({
  view,
  keepManual,
  onRetry,
}: {
  view: CountsView;
  keepManual: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  if (view.kind === "loading")
    return (
      <p className="imp-result-counts" role="status">
        {t("importResult.rollback.counts.loading")}
      </p>
    );
  if (view.kind === "expired")
    return (
      <p className="imp-result-counts" role="alert">
        {t("importResult.rollback.error.expired")}
      </p>
    );
  if (view.kind === "error") {
    const code = codeOf(view.failure);
    return (
      <div className="imp-result-counts" role="alert">
        <p>
          {t("importResult.rollback.counts.error")}
          {code ? ` ${t("import.refused.code", { code })}` : ""}
        </p>
        <Button label={t("importResult.retry")} variant="secondary" onClick={onRetry} />
      </div>
    );
  }
  const { transactions, changed, transfers, skippedLater } = view.counts;
  return (
    <div className="imp-result-counts" role="status">
      <p>
        {keepManual
          ? t("importResult.rollback.counts.keep", { count: String(transactions), changed: String(changed) })
          : t("importResult.rollback.counts.all", {
              count: String(transactions + changed),
              changed: String(changed),
            })}
      </p>
      {transfers > 0 ? (
        <p>{t("importResult.rollback.counts.transfers", { count: String(transfers) })}</p>
      ) : null}
      {skippedLater > 0 ? (
        <p>{t("importResult.rollback.counts.skippedLater", { count: String(skippedLater) })}</p>
      ) : null}
    </div>
  );
}

function rollbackError(t: Translate, f: Failure): ReactNode {
  const text = f.network
    ? t("importResult.rollback.error.network")
    : f.code === "IMPORT_ROLLBACK_EXPIRED"
      ? t("importResult.rollback.error.expired")
      : f.code === "BATCH_STATE_CONFLICT"
        ? t("importResult.rollback.error.conflict")
        : t("importResult.rollback.error");
  const code = codeOf(f);
  return code ? `${text} ${t("import.refused.code", { code })}` : text;
}
