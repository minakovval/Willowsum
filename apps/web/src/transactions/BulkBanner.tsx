import { useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Banner, Button, Dialog, Progress } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  actionOf,
  bulkFailure,
  issueReasonsText,
  issueText,
  PAIR_ACTIONS,
  pairActionOf,
  plural,
  reasonsText,
  reasonText,
  setTracked,
  skippedCount,
  type BulkFailure,
  type BulkReport,
  type Tracked,
} from "./bulk.ts";
import { BulkError } from "./BulkDialog.tsx";

const REPORT = {
  setCategory: "bulk.report.setCategory",
  addTags: "bulk.report.addTags",
  confirmCategory: "bulk.report.confirmCategory",
} as const;
const PROGRESS = {
  setCategory: "bulk.progress.setCategory",
  addTags: "bulk.progress.addTags",
  confirmCategory: "bulk.progress.confirmCategory",
} as const;

/**
 * The strip above the list (DAT-03@PoC FR 6, 8–10; canvas PocBulkProgress, PocBulkReport): «Оброблено X з N» while the
 * action runs; then the report — changed and skipped with reasons, «Деталі», «Відмінити» with the time left of the
 * 24-hour window (inactive after it, AC4); «Перервано» with «Продовжити»; after «Відмінити» — restored and «не
 * відновлено». `now` — the clock of the time left. `onChanged` — the records changed (the list reads its page again).
 */
export function BulkBanner({
  tracked,
  failed,
  reload,
  now,
  onChanged,
}: {
  tracked: Tracked;
  failed: { code?: string | undefined } | null;
  reload: () => void;
  now: () => number;
  onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<BulkFailure | null>(null);
  const [details, setDetails] = useState(false);
  const report = tracked.report;
  if (failed)
    return (
      <div className="bulk-banner">
        <Banner
          tone="error"
          title={t("bulk.error.title")}
          text={failed.code ? t("tx.error.code", { code: failed.code }) : undefined}
          action={{ label: t("bulk.error.retry"), onAction: reload }}
        />
      </div>
    );
  if (report === null) return null;
  const action = actionOf(report.action) ?? "setCategory";
  const pair = pairActionOf(report.action);
  const close = () => setTracked(null);
  const act = (path: "undo" | "resume") => {
    setBusy(true);
    setFailure(null);
    const params = { params: { path: { actionId: report.id } } };
    void outcome(
      path === "undo"
        ? api.POST("/v1/bulk-actions/{actionId}/undo", params)
        : api.POST("/v1/bulk-actions/{actionId}/resume", params),
    ).then((o) => {
      setBusy(false);
      if (!o.ok) {
        setFailure(bulkFailure(o));
        return;
      }
      setTracked({ id: report.id, report: o.data });
      if (o.data.status !== "running") onChanged();
    });
  };

  if (report.status === "running") {
    const title = tracked.label
      ? t("bulk.progress.setCategoryTo", { name: tracked.label })
      : t(PROGRESS[action]);
    return (
      <div className="bulk-banner">
        <Banner
          tone="info"
          label={t("bulk.progress.label")}
          title={
            pair ? t(PAIR_ACTIONS[pair].progress) : action === "setCategory" ? title : t(PROGRESS[action])
          }
          text={t("bulk.progress.count", { processed: report.processed, count: report.count })}
        >
          <span className="ws-muted">{t("bulk.progress.keepWorking")}</span>
          <Progress value={report.processed} max={report.count} label={t("bulk.progress.label")} text="" />
        </Banner>
      </div>
    );
  }

  const skipped = skippedCount(report.skipped);
  const target = plural(t, locale, "bulk.tx", report.count);
  let title: string;
  let body: string[] = [];
  if (report.status === "undone") {
    title = t("bulk.report.undone", { restored: report.undo.restored, notRestored: report.undo.notRestored });
  } else if (report.status === "interrupted") {
    title = t("bulk.report.interrupted");
    body = [t("bulk.progress.count", { processed: report.processed, count: report.count })];
  } else {
    title = pair
      ? t(PAIR_ACTIONS[pair].report, { changed: report.changed, count: report.count })
      : t(REPORT[action], { changed: report.changed, target });
    if (skipped > 0) {
      const invalid = report.skippedRecords.filter((r) => r.reason === "invalid").map((r) => r.issue);
      const reasons = pair ? issueReasonsText(t, report.skipped, invalid) : reasonsText(t, report.skipped);
      body.push(t("bulk.report.skipped", { count: skipped, reasons }));
    }
  }
  const left = report.undo.until ? Date.parse(report.undo.until) - now() : 0;
  const canUndo = report.status !== "undone" && report.undo.available && left > 0;
  if (canUndo) {
    const minutes = Math.floor(left / 60_000);
    body.push(t("bulk.report.undoLeft", { hours: Math.floor(minutes / 60), minutes: minutes % 60 }));
  }

  const interrupted = report.status === "interrupted";
  const undo = {
    label: t("bulk.report.undo"),
    loading: busy,
    onAction: () => act("undo"),
    disabledReason: canUndo ? undefined : t("bulk.report.undoGone"),
  };
  // CMP-19: one action per banner — «Продовжити» for an interrupted action, otherwise «Відмінити». «Деталі» and
  // the second command of an interrupted action are quiet buttons under the text (a question for the lead in the PR).
  const main = interrupted
    ? { label: t("bulk.report.resume"), loading: busy, onAction: () => act("resume") }
    : report.status !== "undone"
      ? undo
      : undefined;
  const more = report.skippedRecords.length > 0 || interrupted || failure !== null;
  return (
    <div className="bulk-banner">
      <Banner
        tone={interrupted ? "warning" : "success"}
        title={title}
        text={body.length ? body.join(" ") : undefined}
        action={main}
        onDismiss={close}
        closeLabel={t("bulk.report.closeBanner")}
      >
        {more ? (
          <>
            {failure ? <BulkError failure={failure} /> : null}
            {report.skippedRecords.length > 0 ? (
              <Button
                size="sm"
                variant="quiet"
                label={t("bulk.report.details")}
                onClick={() => setDetails(true)}
              />
            ) : null}
            {interrupted ? (
              <Button
                size="sm"
                variant="quiet"
                label={undo.label}
                loading={busy}
                onClick={undo.onAction}
                {...(canUndo ? {} : { disabled: true as const, disabledReason: t("bulk.report.undoGone") })}
              />
            ) : null}
          </>
        ) : null}
      </Banner>
      {details ? <Details report={report} onClose={() => setDetails(false)} /> : null}
    </div>
  );
}

/**
 * «Деталі»: each skipped record with its reason; an unavailable one is never named (AC5). A proposal's id is its card's,
 * not an operation's, so it has no link.
 */
function Details({ report, onClose }: { report: BulkReport; onClose: () => void }) {
  const t = useI18n().t;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("bulk.details.title")}
      closeLabel={t("bulk.close")}
      align="start"
      actions={[{ label: t("bulk.close"), onClick: onClose, variant: "secondary" }]}
    >
      <ul className="bulk-details">
        {report.skippedRecords.map((r) => (
          <li key={r.id}>
            {r.reason === "unavailable" ? (
              <span>{t("bulk.details.unavailable")}</span>
            ) : report.action.startsWith("proposals.") ? (
              <span>{t("pairs.bulk.details.proposal")}</span>
            ) : (
              <a href={hrefFor(transactionPath(r.id))}>{t("bulk.details.open")}</a>
            )}{" "}
            <span className="ws-muted">
              — {r.reason === "invalid" ? issueText(t, r.issue) : reasonText(t, r.reason)}
            </span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
