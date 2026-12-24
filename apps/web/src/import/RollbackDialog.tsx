import { useEffect, useState, type ReactNode } from "react";
import { formatNumber, useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import { Button, Dialog } from "@willowsum/ui";
import type { RollbackCounts, RollbackMode } from "./resultApi.ts";
import { whenText } from "./resultModel.ts";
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
  /**
   * IMP-16@main-flows FR 6 (G17): the wording and the two blocks of «Скасувати імпорт» — «Що зникне» and «Що лишиться».
   * Without it the dialog is the PoC «Відкотити партію» of the history tab.
   */
  cancel?: { appliedAt: string; until: string } | undefined;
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
  cancel,
}: {
  batchId: string;
  open: boolean;
  rolling: boolean;
  failure: Failure | null;
  onClose: () => void;
  onRollback: (mode: RollbackMode) => Promise<boolean>;
  cancel?: { appliedAt: string; until: string } | undefined;
}) {
  const { t, locale } = useI18n();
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
      title={
        cancel
          ? t("importDone.dialog.title", { date: whenText(locale, cancel.appliedAt) })
          : t("importResult.rollback.dialog.title")
      }
      text={
        cancel
          ? t("importDone.dialog.text", { until: whenText(locale, cancel.until) })
          : t("importResult.rollback.dialog.text")
      }
      icon="warning"
      tone="warning"
      align="start"
      closeLabel={t("shell.close")}
      busy={rolling}
      error={failure ? rollbackError(t, failure) : undefined}
      actions={[
        {
          label: cancel ? t("importDone.dialog.dismiss") : t("importResult.rollback.cancel"),
          onClick: onClose,
          variant: "secondary",
        },
        {
          label: cancel ? t("importDone.dialog.confirm") : t("importResult.rollback.confirm"),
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
      {/* «Скасувати імпорт» names the numbers in its two blocks: the sentence of the PoC dialog is not repeated there. */}
      <RollbackCountsNote view={counts.view} keepManual={keepManual} onRetry={load} sentence={!cancel} />
      {cancel && counts.view.kind === "ready" ? (
        <CancelBlocks counts={counts.view.counts} keepManual={keepManual} />
      ) : null}
    </Dialog>
  );
}

/** «Буде відкочено транзакцій: N. Змінених вручну, що збережуться: M.» (IMP-16 FR 4): the API's whole numbers, shown as they are. */
function RollbackCountsNote({
  view,
  keepManual,
  onRetry,
  sentence,
}: {
  view: CountsView;
  keepManual: boolean;
  onRetry: () => void;
  sentence: boolean;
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
      {sentence ? (
        <p>
          {keepManual
            ? t("importResult.rollback.counts.keep", {
                count: String(transactions),
                changed: String(changed),
              })
            : t("importResult.rollback.counts.all", {
                count: String(transactions + changed),
                changed: String(changed),
              })}
        </p>
      ) : null}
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

const REASON = {
  changed: "importDone.reason.changed",
  elsewhere: "importDone.reason.elsewhere",
  rule: "importDone.reason.rule",
  recurring: "importDone.reason.recurring",
  budget: "importDone.reason.budget",
  merged: "importDone.reason.merged",
  system: "importDone.reason.system",
} as const satisfies Record<string, MessageKey>;

type Kept = { id: string; reasons: readonly (keyof typeof REASON)[] }[];

/** The reasons of the kept ones, each named once, in the order they first occur. */
const reasonsOf = (t: Translate, kept: Kept): string =>
  [...new Set(kept.flatMap((k) => k.reasons))].map((r) => t(REASON[r])).join("; ");

/** The UI knows of rules only from a kept account or category a rule points at (the counts carry no rules of the batch). */
const hasRules = (removal: { accounts: { keep: Kept }; categories: { keep: Kept } } | null): boolean =>
  !!removal && [...removal.accounts.keep, ...removal.categories.keep].some((k) => k.reasons.includes("rule"));

/**
 * IMP-16@main-flows FR 6: «Що зникне» — transactions, pairs between them, accounts, currencies added to existing accounts, categories and groups the import made
 * and nothing else uses; «Що лишиться» — what was changed by hand (with «Показати»), accounts and categories in use, each
 * with the reason, and the rules from this history. The counts are the API's (`GET …/rollback`), for the box's state.
 */
function CancelBlocks({ counts, keepManual }: { counts: RollbackCounts; keepManual: boolean }) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const removal = counts.removal ? (keepManual ? counts.removal.keepChanged : counts.removal.all) : null;
  return (
    <div className="imp-cancel-blocks">
      <section aria-labelledby="imp-cancel-vanish">
        <h3 id="imp-cancel-vanish" className="imp-result-heading">
          {t("importDone.dialog.vanish")}
        </h3>
        <ul>
          <li>
            {t("importDone.dialog.vanish.transactions", {
              count: num(keepManual ? counts.transactions : counts.transactions + counts.changed),
            })}
          </li>
          {/* A line with 0 is not shown; the transactions always are. */}
          {(
            [
              ["importDone.dialog.vanish.pairs", counts.pairs],
              ["importDone.dialog.vanish.accounts", removal?.accounts.remove.length ?? 0],
              ["importDone.dialog.vanish.wallets", removal?.wallets.remove.length ?? 0],
              ["importDone.dialog.vanish.categories", removal?.categories.remove.length ?? 0],
              ["importDone.dialog.vanish.groups", removal?.groups.remove.length ?? 0],
            ] as const
          )
            .filter(([, n]) => n > 0)
            .map(([key, n]) => (
              <li key={key}>{t(key, { count: num(n) })}</li>
            ))}
        </ul>
      </section>
      <section aria-labelledby="imp-cancel-keep">
        <h3 id="imp-cancel-keep" className="imp-result-heading">
          {t("importDone.dialog.keep")}
        </h3>
        <ul>
          {keepManual && counts.changed > 0 ? (
            <li>
              {t("importDone.dialog.keep.changed", { count: num(counts.changed) })}
              <br />
              <span className="ws-muted">{t("importDone.dialog.keep.changed.reason")}</span>
            </li>
          ) : null}
          {removal && removal.accounts.keep.length > 0 ? (
            <li>
              {t("importDone.dialog.keep.accounts", {
                count: num(removal.accounts.keep.length),
                reasons: reasonsOf(t, removal.accounts.keep),
              })}
            </li>
          ) : null}
          {removal && removal.wallets.keep.length > 0 ? (
            <li>
              {t("importDone.dialog.keep.wallets", {
                count: num(removal.wallets.keep.length),
                reasons: reasonsOf(
                  t,
                  removal.wallets.keep.map((w) => ({
                    id: `${w.accountId}/${w.currency}`,
                    reasons: w.reasons,
                  })),
                ),
              })}
            </li>
          ) : null}
          {removal && removal.categories.keep.length > 0 ? (
            <li>
              {t("importDone.dialog.keep.categories", {
                count: num(removal.categories.keep.length),
                reasons: reasonsOf(t, removal.categories.keep),
              })}
            </li>
          ) : null}
          {hasRules(removal) ? <li>{t("importDone.dialog.keep.rules")}</li> : null}
        </ul>
      </section>
    </div>
  );
}
