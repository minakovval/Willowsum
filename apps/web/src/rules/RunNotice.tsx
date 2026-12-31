import { useEffect, useState } from "react";
import { formatDate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, IconButton, Progress } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { POLL_MS } from "../transactions/bulk.ts";
import { codeOf, isBulkRun, type Run } from "./api.ts";

/** The calendar day of an instant in the user's time zone (the deadline of «Відмінити» as the user's clock shows it). */
const localDay = (iso: string): string => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** The text of each refusal of «Відмінити» (BUD-14 «Стани інтерфейсу», README «Правила категорій»). */
const UNDO_REFUSED: Readonly<Record<string, MessageKey>> = {
  RULE_RUN_UNDO_EXPIRED: "rules.run.expired",
  RULE_RUN_UNDONE: "rules.run.alreadyUndone",
  RULE_RUN_RUNNING: "rules.run.running",
};

/**
 * The result of «Застосувати до N наявних транзакцій, що підходять» (BUD-14@PoC FR 7, AC2, AC4–AC6): the first 500 are
 * processed at once, the rest in the background with «Оброблено X з N»; then what changed, «Пропущено: ручні зміни (N)»
 * and «Відмінити» for 7 days (only values the run changed and nothing changed since). A running run is read every
 * second; when it ends the table is read again (its «Застосовано: N»). Not a toast: it stays until closed.
 */
export function RunNotice({
  run,
  onChange,
  onReload,
  onDismiss,
}: {
  run: Run;
  onChange: (run: Run) => void;
  onReload: () => void;
  onDismiss: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [refused, setRefused] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const bulk = isBulkRun(run);
  // A run over the uncategorized has no rule to name, so its texts say what is counted: transactions.
  const progress = t(bulk ? "rules.run.progressAll" : "rules.run.progress", {
    done: run.processed,
    total: run.count,
  });
  // Nothing was found to change, so there is nothing to undo.
  const nothing = bulk && run.count === 0;
  const active = run.status === "running" || run.status === "undoing";

  useEffect(() => {
    if (!active) return;
    let live = true;
    const timer = window.setInterval(() => {
      const params = { params: { path: { runId: run.id } } };
      void outcome(
        bulk
          ? api.GET("/v1/category-rule-bulk-runs/{runId}", params)
          : api.GET("/v1/category-rule-runs/{runId}", params),
      ).then((o) => {
        if (!live || !o.ok) return;
        onChange(o.data);
        if (o.data.status !== "running" && o.data.status !== "undoing") onReload();
      });
    }, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, active, bulk, run.id, onChange, onReload]);

  const undo = async () => {
    if (busy) return;
    setBusy(true);
    setRefused(null);
    const args = { params: { path: { runId: run.id } }, body: {} };
    const o = await outcome(
      bulk
        ? api.POST("/v1/category-rule-bulk-runs/{runId}/undo", args)
        : api.POST("/v1/category-rule-runs/{runId}/undo", args),
    );
    setBusy(false);
    if (o.ok) {
      onChange(o.data);
      onReload();
    } else setRefused(UNDO_REFUSED[codeOf(o) ?? ""] ?? "rules.run.undoError");
  };

  const until = run.undo.until ? formatDate(locale, localDay(run.undo.until)) : null;
  return (
    <section className="ws-card rules-run" role="status">
      <div className="rules-run-body">
        {active ? (
          <Progress
            label={run.status === "undoing" ? t("rules.run.undoing") : progress}
            value={run.processed}
            max={run.count}
            state="running"
            text={run.status === "undoing" ? t("rules.run.undoing") : progress}
          />
        ) : run.status === "undone" ? (
          <p>
            {t(bulk ? "rules.run.undoneAll" : "rules.run.undone", {
              restored: run.undo.restored,
              notRestored: run.undo.notRestored,
            })}
          </p>
        ) : (
          <>
            <p>
              {nothing
                ? t("rules.run.noneAll")
                : t(bulk ? "rules.run.doneAll" : "rules.run.done", {
                    changed: run.changed,
                    count: run.count,
                  })}
            </p>
            {run.skipped.manual > 0 ? (
              <p>{t("rules.run.skipped.manual", { count: run.skipped.manual })}</p>
            ) : null}
            {run.skipped.unavailable > 0 ? (
              <p>{t("rules.run.skipped.unavailable", { count: run.skipped.unavailable })}</p>
            ) : null}
            {run.undo.available && until && !nothing ? (
              <p className="ws-muted">{t("rules.run.undoUntil", { date: until })}</p>
            ) : null}
          </>
        )}
        {refused ? (
          <p className="rules-failure" role="alert">
            {t(refused)}
          </p>
        ) : null}
      </div>
      <div className="rules-run-actions">
        {run.status === "completed" && run.undo.available && !nothing ? (
          <Button label={t("rules.run.undo")} loading={busy} onClick={() => void undo()} />
        ) : null}
        {!active ? <IconButton icon="close" label={t("rules.run.dismiss")} onClick={onDismiss} /> : null}
      </div>
    </section>
  );
}
