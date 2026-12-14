import { useEffect, useState } from "react";
import { formatDate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, IconButton, Progress } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { POLL_MS } from "../../transactions/bulk.ts";
import { codeOf, type Run } from "../api.ts";
import type { Accepted } from "./api.ts";

/** What the page learns when the acceptance went through: the rules written, and the run of «Застосувати до наявних». */
export type Done = Pick<Accepted, "rules" | "transfers" | "run">;

/** The text of each refusal of the acceptance (server «Прийняття», rows 237; `LIMIT_REACHED` — BUD-14 FR 3). */
export const REFUSED: Readonly<Record<string, MessageKey>> = {
  HISTORY_SUGGESTION_CATEGORY_DELETED: "suggestions.accept.categoryDeleted",
  HISTORY_SUGGESTIONS_CHANGED: "suggestions.accept.changed",
  RULE_RUN_RUNNING: "rules.run.running",
  LIMIT_REACHED: "rules.error.limit",
};

/** The calendar day of an instant in the user's time zone (the deadline of «Скасувати застосування»). */
const localDay = (iso: string): string => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

const UNDO_REFUSED: Readonly<Record<string, MessageKey>> = {
  RULE_RUN_UNDO_EXPIRED: "rules.run.expired",
  RULE_RUN_UNDONE: "rules.run.alreadyUndone",
  RULE_RUN_RUNNING: "rules.run.running",
};

/**
 * What the acceptance did (AC24, AC25): «Створено правил: N. Категорії наявних транзакцій не змінено.», or the progress
 * of the run, then «Категорії отримали … пропущено через ручні зміни: …» (and how many a «Переказ» rule left untouched)
 * with «Скасувати застосування» for 7 days. Stays until closed; the run is read every second while it runs.
 */
export function AcceptNotice({
  done,
  onChange,
  onDismiss,
  onReload,
}: {
  done: Done;
  onChange: (done: Done) => void;
  onDismiss: () => void;
  onReload: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [refused, setRefused] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const run: Run | null = done.run as Run | null;
  const active = run !== null && (run.status === "running" || run.status === "undoing");

  useEffect(() => {
    if (!run || !active) return;
    let live = true;
    const timer = window.setInterval(() => {
      void outcome(api.GET("/v1/category-rule-runs/{runId}", { params: { path: { runId: run.id } } })).then(
        (o) => {
          if (!live || !o.ok) return;
          onChange({ ...done, run: o.data });
          if (o.data.status !== "running" && o.data.status !== "undoing") onReload();
        },
      );
    }, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, active, run, done, onChange, onReload]);

  const undo = async () => {
    if (!run || busy) return;
    setBusy(true);
    setRefused(null);
    const o = await outcome(
      api.POST("/v1/category-rule-runs/{runId}/undo", { params: { path: { runId: run.id } }, body: {} }),
    );
    setBusy(false);
    if (o.ok) {
      onChange({ ...done, run: o.data });
      onReload();
    } else setRefused(UNDO_REFUSED[codeOf(o) ?? ""] ?? "rules.run.error");
  };

  const created = done.rules.length;
  const until = run?.undo.until ? formatDate(locale, localDay(run.undo.until)) : null;
  return (
    <section className="ws-card sug-notice" role="status">
      <div className="sug-notice-body">
        {run && active ? (
          <Progress
            label={t("suggestions.accept.progress", { done: run.processed, total: run.count })}
            value={run.processed}
            max={Math.max(run.count, 1)}
            state="running"
            text={t("suggestions.accept.progress", { done: run.processed, total: run.count })}
          />
        ) : run && run.status === "undone" ? (
          <p>{t("rules.run.undone", { restored: run.undo.restored, notRestored: run.undo.notRestored })}</p>
        ) : run ? (
          <>
            <p>
              {t("suggestions.accept.doneApplied", {
                count: created,
                applied: run.changed,
                skipped: run.skipped.manual,
              })}
            </p>
            {done.transfers > 0 ? (
              <p>{t("suggestions.accept.doneTransfers", { transfers: done.transfers })}</p>
            ) : null}
            {run.undo.available && until ? (
              <p className="ws-muted">{t("suggestions.accept.undoUntil", { date: until })}</p>
            ) : null}
          </>
        ) : (
          <>
            <p>{t("suggestions.accept.done", { count: created })}</p>
            {done.transfers > 0 ? (
              <p>{t("suggestions.accept.doneTransfers", { transfers: done.transfers })}</p>
            ) : null}
          </>
        )}
        {refused ? (
          <p className="rules-failure" role="alert">
            {t(refused)}
          </p>
        ) : null}
      </div>
      <div className="sug-notice-actions">
        {run && run.status === "completed" && run.undo.available ? (
          <Button label={t("suggestions.accept.undo")} loading={busy} onClick={() => void undo()} />
        ) : null}
        {!active ? <IconButton icon="close" label={t("rules.run.dismiss")} onClick={onDismiss} /> : null}
      </div>
    </section>
  );
}
